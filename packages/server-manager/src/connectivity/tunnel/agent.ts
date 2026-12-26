import net from 'node:net';
import tls from 'node:tls';
import { SecureChannel } from './channel';
import {
  PROTOCOL_VERSION,
  deriveSessionKey,
  isValidTunnelId,
  isValidTunnelToken,
  type TunnelControlMessage,
} from './protocol';
import type { TunnelState } from '@noma/shared';

/** Parsed relay control URL. Only tcp:// (loopback only) and tls:// are accepted. */
export interface RelayEndpoint {
  host: string;
  port: number;
  secure: boolean;
  url: string;
}

export function parseRelayUrl(value: string): RelayEndpoint {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('The relay address is not a valid URL. Use tls://relay.example.com:7444.');
  }
  if (url.protocol !== 'tcp:' && url.protocol !== 'tls:') {
    throw new Error('The relay address must start with tcp:// or tls://.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || !/^[a-zA-Z0-9.:_-]+$/.test(host)) throw new Error('The relay address has an invalid host name.');
  const port = url.port ? Number(url.port) : 0;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The relay address needs a port, for example tls://relay.example.com:7444.');
  if (url.pathname && url.pathname !== '/' ) throw new Error('The relay address must not contain a path.');
  if (url.username || url.password) throw new Error('Do not put credentials in the relay address.');
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (url.protocol === 'tcp:' && !loopback) {
    throw new Error('Plain tcp:// relay addresses are only allowed on this computer (127.0.0.1). Use tls:// for a relay on the internet.');
  }
  return { host, port, secure: url.protocol === 'tls:', url: `${url.protocol}//${host.includes(':') ? `[${host}]` : host}:${port}` };
}

export interface TunnelAgentStatus {
  state: TunnelState;
  publicAddress: string | null;
  latencyMs: number | null;
  connectedAt: string | null;
  attempts: number;
  nextRetryAt: string | null;
  reason: string | null;
  lastError: string | null;
  revoked: boolean;
  activeStreams: number;
}

export interface TunnelAgentOptions {
  relayUrl: string;
  tunnelId: string;
  token: string;
  targetHost?: string;
  targetPort: number;
  maxStreams?: number;
  /** Reconnect backoff. Set enabled false for a single attempt (used when revoking or rotating). */
  reconnect?: { enabled?: boolean; baseDelayMs?: number; maxDelayMs?: number; factor?: number; jitter?: number };
  pingIntervalMs?: number;
  connectTimeoutMs?: number;
  onStatus?: (status: TunnelAgentStatus) => void;
  log?: (message: string) => void;
  tls?: { rejectUnauthorized?: boolean; ca?: string };
}

interface AgentStream {
  sid: number;
  socket: net.Socket;
  open: boolean;
  openTimer: NodeJS.Timeout | null;
  suspended: boolean;
  /** Data from the relay that arrived before the local target connection was ready. */
  pending: Buffer[];
}

const HANDSHAKE_LIMIT = 4096;

/**
 * Noma Tunnel Agent. Runs next to the Minecraft server and makes only OUTBOUND connections to
 * the relay. It forwards relay streams to one fixed local TCP target (the Minecraft server port)
 * and never accepts commands, file access or any other destination from the relay.
 */
export class TunnelAgent {
  private readonly options: TunnelAgentOptions;
  private readonly endpoint: RelayEndpoint;
  private state: TunnelState = 'disconnected';
  private lastError: string | null = null;
  private reason: string | null = null;
  private revoked = false;
  private publicAddress: string | null = null;
  private latencyMs: number | null = null;
  private connectedAt: string | null = null;
  private attempts = 0;
  private failures = 0;
  private nextRetryAt: string | null = null;
  private stopped = true;
  private socket: net.Socket | null = null;
  private channel: SecureChannel | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private connectTimer: NodeJS.Timeout | null = null;
  private handshakeTimer: NodeJS.Timeout | null = null;
  private readonly streams = new Map<number, AgentStream>();
  private readonly maxStreams: number;
  private lastStatusJson = '';

  constructor(options: TunnelAgentOptions) {
    this.options = options;
    this.endpoint = parseRelayUrl(options.relayUrl);
    if (!isValidTunnelId(options.tunnelId)) throw new Error('The tunnel id is not valid.');
    if (!isValidTunnelToken(options.token)) throw new Error('The tunnel token is not valid.');
    if (!Number.isInteger(options.targetPort) || options.targetPort < 1 || options.targetPort > 65535) {
      throw new Error('The tunnel target port is not valid.');
    }
    this.maxStreams = options.maxStreams ?? 32;
  }

  get status(): TunnelAgentStatus {
    return {
      state: this.state,
      publicAddress: this.publicAddress,
      latencyMs: this.latencyMs,
      connectedAt: this.connectedAt,
      attempts: this.attempts,
      nextRetryAt: this.nextRetryAt,
      reason: this.reason,
      lastError: this.lastError,
      revoked: this.revoked,
      activeStreams: this.streams.size,
    };
  }

  /** Starts connecting and reconnecting (with exponential backoff) until stop() is called. */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.revoked = false;
    this.failures = 0;
    this.setState('connecting', { reason: 'Connecting to the relay...', lastError: null, nextRetryAt: null });
    this.attemptConnect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.endConnection();
    this.destroyStreams();
    this.setState('disconnected', { reason: null, nextRetryAt: null });
  }

  private setState(next: TunnelState, patch: Partial<{ reason: string | null; lastError: string | null; nextRetryAt: string | null }> = {}): void {
    this.state = next;
    if ('reason' in patch) this.reason = patch.reason ?? null;
    if ('lastError' in patch) this.lastError = patch.lastError ?? null;
    if ('nextRetryAt' in patch) this.nextRetryAt = patch.nextRetryAt ?? null;
    const snapshot = this.status;
    const json = JSON.stringify(snapshot);
    if (json === this.lastStatusJson) return;
    this.lastStatusJson = json;
    try {
      this.options.onStatus?.(snapshot);
    } catch {
      // status listeners must never break the tunnel
    }
  }

  private log(message: string): void {
    try {
      this.options.log?.(message);
    } catch {
      // ignore
    }
  }

  private endConnection(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
    const channel = this.channel;
    this.channel = null;
    if (channel) channel.destroy();
    const socket = this.socket;
    this.socket = null;
    if (socket) socket.destroy();
    this.destroyStreams();
  }

  private destroyStreams(): void {
    for (const stream of Array.from(this.streams.values())) {
      if (stream.openTimer) clearTimeout(stream.openTimer);
      stream.socket.destroy();
    }
    this.streams.clear();
  }

  private attemptConnect(): void {
    if (this.stopped) return;
    this.attempts++;
    this.setState(this.attempts === 1 ? 'connecting' : 'reconnecting', { nextRetryAt: null });
    const { host, port, secure } = this.endpoint;
    this.log(`Connecting to relay ${this.endpoint.url} (attempt ${this.attempts})`);

    const socket: net.Socket = secure
      ? tls.connect({
          host,
          port,
          servername: net.isIP(host) ? undefined : host,
          rejectUnauthorized: this.options.tls?.rejectUnauthorized !== false,
          ca: this.options.tls?.ca,
        })
      : net.connect({ host, port });
    this.socket = socket;
    socket.setNoDelay(true);

    const connectTimeout = this.options.connectTimeoutMs ?? 8000;
    this.connectTimer = setTimeout(() => {
      if (this.socket === socket && !this.channel) {
        this.lastError = 'The relay did not answer in time.';
        socket.destroy();
      }
    }, connectTimeout);
    this.connectTimer.unref?.();

    const onConnected = (): void => {
      if (this.socket !== socket || this.stopped) return;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.connectTimer = null;
      const handshake = `${JSON.stringify({ v: PROTOCOL_VERSION, tunnelId: this.options.tunnelId, token: this.options.token })}\n`;
      socket.write(handshake, 'utf8');
      this.handshakeTimer = setTimeout(() => {
        if (this.socket === socket && !this.channel) {
          this.lastError = 'The relay did not complete the handshake.';
          socket.destroy();
        }
      }, connectTimeout);
      this.handshakeTimer.unref?.();
    };

    if (secure) socket.once('secureConnect', onConnected);
    else socket.once('connect', onConnected);

    // Phase 1: read the relay's answer. It is either a plaintext rejection line or the first
    // encrypted frame after the relay accepted the handshake.
    let phase: 'handshake' | 'open' = 'handshake';
    let buffer: Buffer = Buffer.alloc(0);
    const onHandshakeData = (chunk: Buffer): void => {
      if (this.socket !== socket || phase !== 'handshake') return;
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      const nl = buffer.indexOf(0x0a);
      if (nl !== -1 && buffer[0] === 0x7b) {
        // Looks like a plaintext JSON line: a rejection from the relay.
        const line = buffer.subarray(0, nl).toString('utf8');
        try {
          const parsed = JSON.parse(line) as { error?: string; message?: string };
          if (parsed && typeof parsed.error === 'string') {
            this.handleRejection(socket, parsed.error, typeof parsed.message === 'string' ? parsed.message : 'The relay refused the connection.');
            return;
          }
        } catch {
          // fall through: maybe it is an encrypted frame that happens to start with "{"
        }
      }
      if (buffer.length < 4) return;
      const length = buffer.readUInt32BE(0);
      if (length < 28 || length > 64 * 1024) {
        this.lastError = 'The relay sent an invalid handshake.';
        socket.destroy();
        return;
      }
      if (buffer.length < 4 + length) return;
      // Accepted: move to the encrypted channel with the bytes already received.
      phase = 'open';
      if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
      socket.removeListener('data', onHandshakeData);
      const key = deriveSessionKey(this.options.tunnelId, this.options.token);
      const channel = new SecureChannel(socket, key);
      this.channel = channel;
      this.attachChannel(channel, socket);
      socket.emit('data', buffer);
    };
    socket.on('data', onHandshakeData);

    const onSocketGone = (): void => {
      if (this.socket !== socket) return;
      this.handleDisconnect();
    };
    socket.once('error', (e: Error) => {
      if (this.socket === socket && !this.channel) this.lastError = e.message || 'The relay connection failed.';
    });
    socket.once('close', onSocketGone);
  }

  private handleRejection(socket: net.Socket, code: string, message: string): void {
    if (this.socket === socket) this.socket = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.connectTimer = null;
    this.handshakeTimer = null;
    socket.destroy();
    const permanent = code === 'REVOKED' || code === 'AUTH_FAILED' || code === 'BAD_HANDSHAKE';
    if (code === 'REVOKED') this.revoked = true;
    this.lastError = message;
    this.log(`Relay refused the tunnel: ${code}`);
    if (permanent || this.options.reconnect?.enabled === false) {
      this.setState('error', { reason: code === 'REVOKED' ? 'Tunnel revoked' : message, lastError: message, nextRetryAt: null });
      return;
    }
    this.scheduleReconnect(message);
  }

  private attachChannel(channel: SecureChannel, socket: net.Socket): void {
    channel.on('control', (msg: TunnelControlMessage) => {
      if (channel !== this.channel) return;
      switch (msg.t) {
        case 'registered': {
          this.publicAddress = `${msg.publicHost}:${msg.publicPort}`;
          this.connectedAt = new Date().toISOString();
          this.latencyMs = null;
          this.revoked = false;
          this.attempts = 0;
          this.failures = 0;
          this.setState('connected', { reason: null, lastError: null, nextRetryAt: null });
          this.log(`Tunnel ${msg.tunnelId} is connected at ${this.publicAddress}`);
          this.startPing(channel);
          break;
        }
        case 'ping': {
          channel.sendControl({ t: 'pong', ts: msg.ts });
          break;
        }
        case 'pong': {
          if (typeof msg.ts === 'number') this.latencyMs = Math.max(0, Date.now() - msg.ts);
          this.setState('connected');
          break;
        }
        case 'open': {
          this.openStream(channel, msg.sid);
          break;
        }
        case 'close': {
          this.closeStream(msg.sid, false);
          break;
        }
        case 'error': {
          this.lastError = msg.message;
          if (msg.code === 'REVOKED') {
            this.revoked = true;
            this.endConnection();
            this.setState('error', { reason: 'Tunnel revoked', lastError: msg.message, nextRetryAt: null });
          }
          break;
        }
        default:
          break;
      }
    });
    channel.on('data', (sid: number, data: Buffer) => {
      if (channel !== this.channel) return;
      this.writeToStream(sid, data);
    });
    channel.on('error', (e: Error) => {
      if (channel === this.channel) this.lastError = e.message;
    });
    channel.on('drain', () => {
      if (channel !== this.channel) return;
      for (const stream of this.streams.values()) {
        if (stream.open && !stream.socket.destroyed) {
          stream.socket.resume();
          stream.suspended = false;
        }
      }
    });
    socket.once('close', () => {
      if (this.channel === channel) this.handleDisconnect();
    });
  }

  private startPing(channel: SecureChannel): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    const interval = this.options.pingIntervalMs ?? 5000;
    const send = () => {
      if (channel !== this.channel || channel.isClosed) return;
      channel.sendControl({ t: 'ping', ts: Date.now() });
    };
    send();
    this.pingTimer = setInterval(send, interval);
    this.pingTimer.unref?.();
  }

  private openStream(channel: SecureChannel, sid: number): void {
    if (channel !== this.channel) return;
    if (this.streams.size >= this.maxStreams) {
      channel.sendControl({ t: 'open-fail', sid, error: 'The host reached its connection limit.' });
      return;
    }
    const target = net.connect({ host: this.options.targetHost ?? '127.0.0.1', port: this.options.targetPort });
    target.setNoDelay(true);
    const stream: AgentStream = { sid, socket: target, open: false, openTimer: null, suspended: false, pending: [] };
    this.streams.set(sid, stream);
    let settled = false;
    const fail = () => {
      if (this.streams.get(sid) === stream) {
        this.streams.delete(sid);
        if (stream.openTimer) clearTimeout(stream.openTimer);
        target.destroy();
        if (!channel.isClosed) channel.sendControl({ t: 'open-fail', sid });
      }
    };
    stream.openTimer = setTimeout(() => {
      if (!settled) fail();
    }, 5000);
    stream.openTimer.unref?.();
    target.once('connect', () => {
      settled = true;
      if (stream.openTimer) clearTimeout(stream.openTimer);
      if (this.streams.get(sid) !== stream || channel.isClosed) {
        target.destroy();
        return;
      }
      stream.open = true;
      channel.sendControl({ t: 'open-ok', sid });
      for (const chunk of stream.pending.splice(0)) target.write(chunk);
    });
    target.on('data', (chunk: Buffer) => {
      if (channel !== this.channel || !stream.open) return;
      channel.sendData(sid, chunk);
      if (channel.congested) {
        target.pause();
        stream.suspended = true;
      }
    });
    target.on('error', () => {
      if (!settled) fail();
      else this.closeStream(sid, true);
    });
    target.on('close', () => {
      if (!settled) fail();
      else this.closeStream(sid, true);
    });
  }

  private writeToStream(sid: number, data: Buffer): void {
    const stream = this.streams.get(sid);
    const channel = this.channel;
    if (!stream || !channel || stream.socket.destroyed) return;
    if (data.length === 0) return;
    if (!stream.open) {
      stream.pending.push(data);
      return;
    }
    const ok = stream.socket.write(data);
    if (!ok) {
      stream.suspended = true;
      channel.sendControl({ t: 'pause', sid });
      stream.socket.once('drain', () => {
        if (stream.socket.destroyed || channel !== this.channel) return;
        stream.suspended = false;
        channel.sendControl({ t: 'resume', sid });
      });
    }
  }

  private closeStream(sid: number, notifyRelay: boolean): void {
    const stream = this.streams.get(sid);
    if (!stream) return;
    this.streams.delete(sid);
    if (stream.openTimer) clearTimeout(stream.openTimer);
    stream.socket.destroy();
    if (notifyRelay && this.channel && !this.channel.isClosed) this.channel.sendControl({ t: 'close', sid });
  }

  private handleDisconnect(): void {
    const wasConnected = this.state === 'connected';
    const lastError = this.lastError;
    this.endConnection();
    if (this.stopped) return;
    if (this.revoked) {
      this.setState('error', { reason: 'Tunnel revoked', nextRetryAt: null });
      return;
    }
    if (this.state === 'error') return;
    // A dropped connection is reported as "Tunnel connection lost" (the raw socket error is kept separately).
    this.scheduleReconnect(wasConnected ? 'Tunnel connection lost' : (lastError ?? 'Could not reach the relay'));
  }

  private scheduleReconnect(message: string): void {
    if (this.stopped) return;
    if (this.options.reconnect?.enabled === false) {
      this.setState('error', { reason: message, lastError: message, nextRetryAt: null });
      return;
    }
    const base = this.options.reconnect?.baseDelayMs ?? 1000;
    const max = this.options.reconnect?.maxDelayMs ?? 30_000;
    const factor = this.options.reconnect?.factor ?? 2;
    const jitter = this.options.reconnect?.jitter ?? 0.2;
    const exponent = Math.min(this.failures, 10);
    this.failures++;
    const raw = Math.min(max, base * Math.pow(factor, exponent));
    const delayMs = Math.max(100, Math.round(raw * (1 + (Math.random() * 2 - 1) * jitter)));
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
    this.setState('reconnecting', { reason: message, lastError: message, nextRetryAt: this.nextRetryAt });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) this.attemptConnect();
    }, delayMs);
    this.retryTimer.unref?.();
  }
}
