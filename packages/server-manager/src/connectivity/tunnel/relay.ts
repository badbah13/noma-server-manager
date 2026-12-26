import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { SecureChannel } from './channel';
import {
  PROTOCOL_VERSION,
  deriveSessionKey,
  isValidTunnelId,
  isValidTunnelToken,
  type TunnelControlMessage,
} from './protocol';

/**
 * Noma Relay: accepts outbound control connections from Noma tunnel agents and accepts incoming
 * Minecraft TCP connections from players on the public internet. It forwards raw TCP bytes over
 * the authenticated, encrypted control connection. It never parses or proxies HTTP and never
 * exposes the daemon API, files or a shell.
 *
 * Each tunnel id gets its own public port from the configured port range, so two Minecraft
 * servers on one relay can never receive each other's traffic.
 */

export interface TunnelRelayOptions {
  /** Control port for agents. 0 picks a free port. */
  controlPort?: number;
  /** Interface the control listener binds to. */
  controlHost?: string;
  /** Interface the public Minecraft TCP listeners bind to (for example 0.0.0.0 on a VPS). */
  publicHost?: string;
  /** Host name or IP advertised to agents as the public address. Defaults to publicHost. */
  publicAdvertiseHost?: string;
  /** Inclusive range of public TCP ports that can be assigned to tunnels. */
  portRange?: [number, number];
  maxConnectionsPerTunnel?: number;
  maxTotalConnections?: number;
  connectionsPerMinutePerIp?: number;
  maxFailedAuthPerMinutePerIp?: number;
  /** How long a tunnel registration stays valid without reconnecting. Refreshed on every connect. */
  registrationTtlSeconds?: number;
  /** JSON file for tunnel registrations (token hashes only, never tokens). */
  stateFile?: string | null;
  pingIntervalMs?: number;
  log?: (message: string) => void;
}

export interface RelayTunnelInfo {
  tunnelId: string;
  publicPort: number;
  connected: boolean;
  revoked: boolean;
  createdAt: string;
  expiresAt: string;
  activeConnections: number;
}

interface Registration {
  tunnelId: string;
  tokenHash: string;
  port: number;
  createdAt: string;
  expiresAt: string;
  revoked: boolean;
}

interface PublicStream {
  sid: number;
  client: net.Socket;
  opened: boolean;
  openTimer: NodeJS.Timeout | null;
  suspended: boolean;
  /** Bytes the player sent before the agent confirmed the stream. Flushed on open-ok. */
  pending: Buffer[];
}

interface AgentSession {
  tunnelId: string;
  socket: net.Socket;
  channel: SecureChannel;
  publicServer: net.Server;
  streams: Map<number, PublicStream>;
  pingTimer: NodeJS.Timeout;
  lastPongAt: number;
  closed: boolean;
}

export interface TunnelRelayHandle extends EventEmitter {
  readonly controlPort: number;
  readonly publicHost: string;
  readonly portRange: [number, number];
  tunnels(): RelayTunnelInfo[];
  revoke(tunnelId: string): boolean;
  unrevoke(tunnelId: string): boolean;
  /** Test and admin helper: drops the agent connection; the agent reconnects on its own. */
  dropAgent(tunnelId: string): void;
  close(): Promise<void>;
}

const MAX_HANDSHAKE_BYTES = 4096;

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly limit: number) {}

  take(key: string, now = Date.now()): boolean {
    let b = this.buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + 60_000 };
      this.buckets.set(key, b);
    }
    b.count++;
    return b.count <= this.limit;
  }

  clear(): void {
    this.buckets.clear();
  }
}

export async function startTunnelRelay(options: TunnelRelayOptions = {}): Promise<TunnelRelayHandle> {
  const publicHost = options.publicHost ?? '127.0.0.1';
  const advertiseCandidate = options.publicAdvertiseHost ?? (publicHost === '0.0.0.0' || publicHost === '::' ? undefined : publicHost);
  if (!advertiseCandidate) {
    throw new Error('Set publicAdvertiseHost: the relay cannot advertise a wildcard bind address to agents.');
  }
  const advertiseHost: string = advertiseCandidate;
  const portRange: [number, number] = options.portRange ?? [30000, 30099];
  if (!Number.isInteger(portRange[0]) || !Number.isInteger(portRange[1]) || portRange[0] < 1 || portRange[0] > portRange[1] || portRange[1] > 65535) {
    throw new Error('The relay port range is not valid.');
  }
  const maxPerTunnel = options.maxConnectionsPerTunnel ?? 32;
  const maxTotal = options.maxTotalConnections ?? 200;
  const ttlMs = (options.registrationTtlSeconds ?? 86_400) * 1000;
  const pingIntervalMs = options.pingIntervalMs ?? 5000;
  const log = options.log ?? (() => undefined);
  const connLimiter = new RateLimiter(options.connectionsPerMinutePerIp ?? 120);
  const authLimiter = new RateLimiter(options.maxFailedAuthPerMinutePerIp ?? 15);

  const registry = new Map<string, Registration>();
  const sessions = new Map<string, AgentSession>();
  const controlSockets = new Set<net.Socket>();
  const reservedPorts = new Set<number>();
  const stateFile = options.stateFile ?? null;
  let sidCounter = 0;
  let totalStreams = 0;
  let closing = false;

  const handle = new EventEmitter() as TunnelRelayHandle & { controlPort: number };

  async function persist(): Promise<void> {
    if (!stateFile) return;
    const tunnels: Record<string, Omit<Registration, 'tunnelId'>> = {};
    for (const [id, reg] of registry) {
      // Only the token hash is stored, never the token itself.
      tunnels[id] = { tokenHash: reg.tokenHash, port: reg.port, createdAt: reg.createdAt, expiresAt: reg.expiresAt, revoked: reg.revoked };
    }
    try {
      await fs.mkdir(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ tunnels }, null, 2), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, stateFile);
    } catch (e) {
      log(`Could not save relay state: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function load(): Promise<void> {
    if (!stateFile) return;
    try {
      const raw = JSON.parse(await fs.readFile(stateFile, 'utf8')) as { tunnels?: Record<string, { tokenHash?: string; port?: number; createdAt?: string; expiresAt?: string; revoked?: boolean }> };
      for (const [id, t] of Object.entries(raw.tunnels ?? {})) {
        if (!isValidTunnelId(id) || typeof t.tokenHash !== 'string' || typeof t.port !== 'number') continue;
        registry.set(id, {
          tunnelId: id,
          tokenHash: t.tokenHash,
          port: t.port,
          createdAt: typeof t.createdAt === 'string' ? t.createdAt : new Date().toISOString(),
          expiresAt: typeof t.expiresAt === 'string' ? t.expiresAt : new Date(Date.now() + ttlMs).toISOString(),
          // Revocations survive a relay restart; ordinary registrations do not need to.
          revoked: t.revoked === true,
        });
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log('Relay state file could not be read; starting empty.');
    }
  }

  function nextFreePort(): number | null {
    for (let p = portRange[0]; p <= portRange[1]; p++) {
      if (reservedPorts.has(p)) continue;
      // Skip ports another relay registration owns.
      let used = false;
      for (const reg of registry.values()) if (reg.port === p) { used = true; break; }
      if (!used) return p;
    }
    return null;
  }

  function listenOn(port: number, onConnection: (socket: net.Socket) => void): Promise<net.Server> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => onConnection(socket));
      server.maxConnections = maxPerTunnel + 16;
      const onError = (e: Error) => {
        server.removeListener('listening', onListening);
        reject(e);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve(server);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen({ port, host: publicHost, exclusive: true });
    });
  }

  function destroyStream(session: AgentSession, sid: number, notifyAgent: boolean): void {
    const stream = session.streams.get(sid);
    if (!stream) return;
    session.streams.delete(sid);
    totalStreams = Math.max(0, totalStreams - 1);
    if (stream.openTimer) clearTimeout(stream.openTimer);
    stream.client.destroy();
    if (notifyAgent && !session.channel.isClosed) session.channel.sendControl({ t: 'close', sid });
  }

  function endSession(session: AgentSession, reason: string): void {
    if (session.closed) return;
    session.closed = true;
    clearInterval(session.pingTimer);
    for (const sid of Array.from(session.streams.keys())) destroyStream(session, sid, false);
    try {
      session.publicServer.close();
    } catch {
      // already closed
    }
    session.channel.destroy();
    if (sessions.get(session.tunnelId) === session) {
      sessions.delete(session.tunnelId);
      log(`Tunnel ${session.tunnelId} disconnected (${reason})`);
      handle.emit('disconnect', { tunnelId: session.tunnelId, reason });
    }
  }

  function attachStreams(session: AgentSession): void {
    session.channel.on('control', (msg: TunnelControlMessage) => {
      if (session.closed) return;
      switch (msg.t) {
        case 'open-ok': {
          const stream = session.streams.get(msg.sid);
          if (!stream) {
            session.channel.sendControl({ t: 'close', sid: msg.sid });
            return;
          }
          if (stream.openTimer) {
            clearTimeout(stream.openTimer);
            stream.openTimer = null;
          }
          stream.opened = true;
          for (const chunk of stream.pending.splice(0)) session.channel.sendData(msg.sid, chunk);
          // The stream was paused until the agent had connected to the Minecraft port.
          stream.suspended = false;
          stream.client.resume();
          break;
        }
        case 'open-fail': {
          destroyStream(session, msg.sid, false);
          break;
        }
        case 'close': {
          destroyStream(session, msg.sid, false);
          break;
        }
        case 'pause': {
          const stream = session.streams.get(msg.sid);
          if (stream) {
            stream.client.pause();
            stream.suspended = true;
          }
          break;
        }
        case 'resume': {
          const stream = session.streams.get(msg.sid);
          if (stream && stream.opened) {
            stream.client.resume();
            stream.suspended = false;
          }
          break;
        }
        case 'pong': {
          session.lastPongAt = Date.now();
          break;
        }
        case 'ping': {
          session.channel.sendControl({ t: 'pong', ts: msg.ts });
          break;
        }
        case 'error': {
          log(`Tunnel ${session.tunnelId} reported an error: ${msg.code}`);
          break;
        }
        default:
          break;
      }
    });
    session.channel.on('data', (sid: number, data: Buffer) => {
      if (session.closed) return;
      const stream = session.streams.get(sid);
      if (!stream || !stream.opened) return;
      const ok = stream.client.write(data);
      if (!ok) {
        stream.suspended = true;
        session.channel.sendControl({ t: 'pause', sid });
        stream.client.once('drain', () => {
          if (stream.client.destroyed || session.closed) return;
          stream.suspended = false;
          session.channel.sendControl({ t: 'resume', sid });
        });
      }
    });
    session.channel.on('error', (e: Error) => {
      log(`Tunnel ${session.tunnelId} protocol error: ${e.message}`);
    });
    session.channel.on('close', () => endSession(session, 'control connection closed'));
  }

  function acceptPublic(session: AgentSession, client: net.Socket): void {
    const reg = registry.get(session.tunnelId);
    if (closing || session.closed || !reg || reg.revoked || !sessions.has(session.tunnelId)) {
      client.destroy();
      return;
    }
    const ip = client.remoteAddress ?? 'unknown';
    if (totalStreams >= maxTotal || session.streams.size >= maxPerTunnel) {
      client.destroy();
      return;
    }
    if (!connLimiter.take(ip)) {
      client.destroy();
      return;
    }
    client.pause();
    client.setNoDelay(true);
    const sid = ++sidCounter;
    const stream: PublicStream = { sid, client, opened: false, openTimer: null, suspended: true, pending: [] };
    stream.openTimer = setTimeout(() => destroyStream(session, sid, true), 10_000);
    stream.openTimer.unref?.();
    session.streams.set(sid, stream);
    totalStreams++;
    session.channel.sendControl({ t: 'open', sid });

    client.on('data', (chunk: Buffer) => {
      if (session.closed || !session.streams.has(sid)) return;
      if (!stream.opened) {
        // The player can talk before the tunnel confirmed the stream; keep the bytes.
        stream.pending.push(chunk);
        return;
      }
      session.channel.sendData(sid, chunk);
      if (session.channel.congested) {
        client.pause();
        stream.suspended = true;
        session.channel.once('drain', () => {
          if (client.destroyed || session.closed || !session.streams.has(sid)) return;
          stream.suspended = false;
          client.resume();
        });
      }
    });
    client.on('end', () => {
      destroyStream(session, sid, true);
    });
    client.on('error', () => destroyStream(session, sid, true));
    client.on('close', () => destroyStream(session, sid, true));
  }

  async function registerTunnel(reg: Registration): Promise<net.Server | null> {
    // Bind a public listener on the reserved port. If the OS port is taken by another program,
    // try other ports from the range.
    const candidates: number[] = [reg.port];
    for (let p = portRange[0]; p <= portRange[1]; p++) if (p !== reg.port) candidates.push(p);
    for (const port of candidates) {
      if (registry.has(reg.tunnelId) && [...registry.values()].some((r) => r !== reg && r.port === port)) continue;
      try {
        let sessionRef: AgentSession | null = null;
        const server = await listenOn(port, (client) => {
          if (sessionRef) acceptPublic(sessionRef, client);
          else client.destroy();
        });
        reg.port = port;
        return Object.assign(server, { __sessionRef: (s: AgentSession) => { sessionRef = s; } });
      } catch {
        continue;
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ control connections
  const controlServer = net.createServer((socket) => {
    if (closing) {
      socket.destroy();
      return;
    }
    const ip = socket.remoteAddress ?? 'unknown';
    controlSockets.add(socket);
    socket.once('close', () => controlSockets.delete(socket));
    socket.setNoDelay(true);
    let header = Buffer.alloc(0);
    let done = false;
    const handshakeTimer = setTimeout(() => {
      if (!done) socket.destroy();
    }, 8000);
    handshakeTimer.unref?.();

    const reject = (error: string, message: string) => {
      if (done) return;
      done = true;
      clearTimeout(handshakeTimer);
      try {
        socket.end(`${JSON.stringify({ error, message })}\n`);
      } catch {
        // ignore
      }
      setTimeout(() => socket.destroy(), 250).unref?.();
    };

    const onData = (chunk: Buffer): void => {
      if (done) return;
      header = Buffer.concat([header, chunk]);
      const nl = header.indexOf(0x0a);
      if (nl === -1) {
        if (header.length > MAX_HANDSHAKE_BYTES) reject('BAD_HANDSHAKE', 'Handshake is too large.');
        return;
      }
      const line = header.subarray(0, nl).toString('utf8');
      const extra = header.subarray(nl + 1);
      socket.removeListener('data', onData);
      let parsed: { v?: unknown; tunnelId?: unknown; token?: unknown };
      try {
        parsed = JSON.parse(line) as typeof parsed;
      } catch {
        reject('BAD_HANDSHAKE', 'Handshake is not valid JSON.');
        return;
      }
      const tunnelId = typeof parsed.tunnelId === 'string' ? parsed.tunnelId : '';
      const token = typeof parsed.token === 'string' ? parsed.token : '';
      if (parsed.v !== PROTOCOL_VERSION || !isValidTunnelId(tunnelId) || !isValidTunnelToken(token)) {
        reject('BAD_HANDSHAKE', 'Handshake fields are missing or not valid.');
        return;
      }
      const now = Date.now();
      const tokenHash = sha256(token);
      let reg = registry.get(tunnelId);
      if (reg && reg.revoked) {
        reject('REVOKED', 'This tunnel was revoked by the relay operator.');
        return;
      }
      if (reg && Date.parse(reg.expiresAt) <= now) {
        registry.delete(tunnelId);
        reg = undefined;
      }
      if (reg) {
        if (reg.tokenHash !== tokenHash) {
          if (!authLimiter.take(ip)) {
            reject('RATE_LIMITED', 'Too many failed authentication attempts.');
            return;
          }
          reject('AUTH_FAILED', 'The tunnel token is not valid for this tunnel id.');
          return;
        }
        reg.expiresAt = new Date(now + ttlMs).toISOString();
      } else {
        const port = nextFreePort();
        if (port === null) {
          reject('NO_PORTS', 'The relay has no free public ports left.');
          return;
        }
        reg = {
          tunnelId,
          tokenHash,
          port,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + ttlMs).toISOString(),
          revoked: false,
        };
        registry.set(tunnelId, reg);
      }
      done = true;
      clearTimeout(handshakeTimer);
      void completeSession(socket, reg, token, extra);
    };
    socket.on('data', onData);
    socket.on('error', () => undefined);
    socket.on('close', () => clearTimeout(handshakeTimer));
  });

  async function completeSession(socket: net.Socket, reg: Registration, token: string, extra: Buffer): Promise<void> {
    // A new connection for the same tunnel id replaces the old one.
    const existing = sessions.get(reg.tunnelId);
    if (existing) endSession(existing, 'replaced by a new connection');

    let server: (net.Server & { __sessionRef?: (s: AgentSession) => void }) | null = null;
    try {
      server = (await registerTunnel(reg)) as (net.Server & { __sessionRef?: (s: AgentSession) => void }) | null;
    } catch {
      server = null;
    }
    if (!server) {
      if (!registry.get(reg.tunnelId)?.revoked) registry.delete(reg.tunnelId);
      try {
        socket.end(`${JSON.stringify({ error: 'NO_PORTS', message: 'The relay could not open a public port for this tunnel.' })}\n`);
      } catch {
        // ignore
      }
      socket.destroy();
      return;
    }
    if (closing || reg.revoked) {
      server.close();
      socket.destroy();
      return;
    }
    const key = deriveSessionKey(reg.tunnelId, token);
    // Switch the socket to the encrypted frame channel. Any bytes that arrived after the handshake
    // line are pushed back first so no frame is lost.
    socket.removeAllListeners('data');
    socket.removeAllListeners('close');
    socket.removeAllListeners('error');
    const session: AgentSession = {
      tunnelId: reg.tunnelId,
      socket,
      channel: null as unknown as SecureChannel,
      publicServer: server,
      streams: new Map(),
      pingTimer: setInterval(() => undefined, 1 << 30),
      lastPongAt: Date.now(),
      closed: false,
    };
    clearInterval(session.pingTimer);
    const channel = new SecureChannel(socket, key);
    session.channel = channel;
    (server as { __sessionRef?: (s: AgentSession) => void }).__sessionRef?.(session);
    sessions.set(reg.tunnelId, session);
    attachStreams(session);
    if (extra.length > 0) socket.emit('data', extra);
    channel.sendControl({
      t: 'registered',
      tunnelId: reg.tunnelId,
      publicHost: advertiseHost,
      publicPort: reg.port,
      expiresAt: reg.expiresAt,
    });
    session.pingTimer = setInterval(() => {
      if (session.closed) return;
      if (Date.now() - session.lastPongAt > Math.max(15_000, pingIntervalMs * 3)) {
        log(`Tunnel ${session.tunnelId} stopped answering; closing it.`);
        endSession(session, 'agent stopped answering');
        return;
      }
      channel.sendControl({ t: 'ping', ts: Date.now() });
    }, pingIntervalMs);
    session.pingTimer.unref?.();
    log(`Tunnel ${session.tunnelId} connected on public port ${reg.port}`);
    handle.emit('connect', { tunnelId: session.tunnelId, publicPort: reg.port });
    void persist();
  }

  await load();
  await new Promise<void>((resolve, reject) => {
    const onError = (e: Error) => reject(e);
    controlServer.once('error', onError);
    controlServer.listen({ port: options.controlPort ?? 0, host: options.controlHost ?? '127.0.0.1' }, () => {
      controlServer.removeListener('error', onError);
      resolve();
    });
  });
  const address = controlServer.address();
  const controlPort = typeof address === 'object' && address ? address.port : options.controlPort ?? 0;

  // Expired registrations lose their public port and reservation.
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, reg] of Array.from(registry.entries())) {
      if (Date.parse(reg.expiresAt) > now) continue;
      const session = sessions.get(id);
      if (session) endSession(session, 'registration expired');
      registry.delete(id);
    }
    connLimiter.clear();
    authLimiter.clear();
  }, 30_000);
  sweeper.unref?.();

  Object.assign(handle, {
    controlPort,
    publicHost: advertiseHost,
    portRange,
    tunnels(): RelayTunnelInfo[] {
      const out: RelayTunnelInfo[] = [];
      for (const reg of registry.values()) {
        const session = sessions.get(reg.tunnelId);
        out.push({
          tunnelId: reg.tunnelId,
          publicPort: reg.port,
          connected: Boolean(session && !session.closed),
          revoked: reg.revoked,
          createdAt: reg.createdAt,
          expiresAt: reg.expiresAt,
          activeConnections: session ? session.streams.size : 0,
        });
      }
      return out;
    },
    revoke(tunnelId: string): boolean {
      const reg = registry.get(tunnelId);
      if (!reg) return false;
      reg.revoked = true;
      const session = sessions.get(tunnelId);
      if (session) {
        session.channel.sendControl({ t: 'error', code: 'REVOKED', message: 'This tunnel was revoked by the relay operator.' });
        endSession(session, 'revoked');
      }
      log(`Tunnel ${tunnelId} revoked`);
      void persist();
      return true;
    },
    unrevoke(tunnelId: string): boolean {
      const reg = registry.get(tunnelId);
      if (!reg) return false;
      reg.revoked = false;
      void persist();
      return true;
    },
    dropAgent(tunnelId: string): void {
      const session = sessions.get(tunnelId);
      if (session) endSession(session, 'dropped by the relay');
    },
    async close(): Promise<void> {
      if (closing) return;
      closing = true;
      clearInterval(sweeper);
      for (const session of Array.from(sessions.values())) endSession(session, 'relay shutting down');
      for (const socket of controlSockets) socket.destroy();
      await new Promise<void>((resolve) => controlServer.close(() => resolve()));
      await persist();
    },
  });

  return handle;
}

export { sha256 as tunnelTokenHash };
