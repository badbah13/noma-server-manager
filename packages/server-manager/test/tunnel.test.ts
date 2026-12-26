import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  NomaRelayTunnelProvider,
  generateTunnelCredentials,
  type TunnelProvider,
  type TunnelStatus,
} from '../src/connectivity/tunnel/provider';
import { startTunnelRelay, type TunnelRelayHandle } from '../src/connectivity/tunnel/relay';
import {
  PROTOCOL_VERSION,
  decryptFrame,
  deriveSessionKey,
  encryptFrame,
  isValidTunnelId,
  isValidTunnelToken,
} from '../src/connectivity/tunnel/protocol';
import { getFreePort, waitFor } from './helpers';

interface EchoTarget {
  port: number;
  connections: () => number;
  accepted: () => number;
  close: () => Promise<void>;
}

async function startEcho(prefix = ''): Promise<EchoTarget> {
  const sockets = new Set<net.Socket>();
  let acceptedCount = 0;
  const server = net.createServer((socket) => {
    acceptedCount++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => socket.write(Buffer.concat([Buffer.from(prefix, 'utf8'), chunk])));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as net.AddressInfo;
  return {
    port: address.port,
    connections: () => sockets.size,
    accepted: () => acceptedCount,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Connects to a TCP port and collects bytes until `expectBytes` arrived or the timeout fires. */
function tcpExchange(port: number, payload: string, expectBytes: number, timeoutMs = 5000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(Buffer.concat(chunks));
    };
    socket.setTimeout(timeoutMs, () => finish(new Error('TCP exchange timed out')));
    socket.once('connect', () => socket.write(payload, 'utf8'));
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= expectBytes) finish(null);
    });
    socket.once('error', (e) => finish(e));
    socket.once('close', () => finish(total >= expectBytes ? null : new Error('Connection closed before the expected data arrived.')));
  });
}

function tcpClosed(port: number, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (closed: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(closed);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => {
      // The port is open; wait to see whether the relay drops this connection right away.
      const timer = setTimeout(() => finish(false), timeoutMs);
      socket.once('close', () => {
        clearTimeout(timer);
        finish(true);
      });
      socket.once('error', () => {
        clearTimeout(timer);
        finish(true);
      });
    });
    socket.once('error', () => finish(true));
  });
}

function portOf(address: string): number {
  return Number(address.slice(address.lastIndexOf(':') + 1));
}

/** Opens a raw TCP connection to the relay control port and sends the plaintext handshake line. */
function sendHandshake(controlPort: number, tunnelId: string, token: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: controlPort });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(`${JSON.stringify({ v: PROTOCOL_VERSION, tunnelId, token })}\n`);
      resolve(socket);
    });
  });
}

function readLine(socket: net.Socket, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => reject(new Error('No rejection line received.')), timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const nl = buffer.indexOf(0x0a);
      if (nl !== -1) {
        clearTimeout(timer);
        socket.removeListener('data', onData);
        resolve(buffer.subarray(0, nl).toString('utf8'));
      }
    };
    socket.on('data', onData);
    socket.once('close', () => {
      clearTimeout(timer);
      reject(new Error('Connection closed without a line.'));
    });
  });
}

const cleanups: Array<() => Promise<unknown>> = [];

async function makeRelay(overrides: Parameters<typeof startTunnelRelay>[0] = {}): Promise<TunnelRelayHandle> {
  const base = await getFreePort();
  const relay = await startTunnelRelay({
    controlPort: 0,
    controlHost: '127.0.0.1',
    publicHost: '127.0.0.1',
    portRange: [base, base + 8],
    pingIntervalMs: 80,
    registrationTtlSeconds: 3600,
    ...overrides,
  });
  cleanups.push(() => relay.close());
  return relay;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    try {
      await fn?.();
    } catch {
      // ignore cleanup failures
    }
  }
});

describe('tunnel protocol', () => {
  it('derives per-tunnel keys and encrypts frames with AES-256-GCM', () => {
    const creds = generateTunnelCredentials();
    expect(isValidTunnelId(creds.tunnelId)).toBe(true);
    expect(isValidTunnelToken(creds.token)).toBe(true);
    expect(isValidTunnelId('../bad')).toBe(false);
    expect(isValidTunnelToken('short')).toBe(false);

    const key = deriveSessionKey(creds.tunnelId, creds.token);
    const otherKey = deriveSessionKey(creds.tunnelId, generateTunnelCredentials().token);
    expect(key.length).toBe(32);
    expect(key.equals(otherKey)).toBe(false);

    const frame = encryptFrame(key, 0, Buffer.from(JSON.stringify({ t: 'ping', ts: 5 }), 'utf8'));
    const decoded = decryptFrame(key, frame.subarray(4));
    expect(decoded).not.toBeNull();
    expect(decoded!.type).toBe(0);
    expect(JSON.parse(decoded!.payload.toString('utf8'))).toEqual({ t: 'ping', ts: 5 });

    // Tampering and wrong keys are rejected by the authentication tag.
    const tampered = Buffer.from(frame.subarray(4));
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    expect(decryptFrame(key, tampered)).toBeNull();
    expect(decryptFrame(otherKey, frame.subarray(4))).toBeNull();
    // The plaintext must not be readable on the wire.
    expect(frame.toString('utf8')).not.toContain('ping');
  });
});

describe('tunnel relay and agent', () => {
  it('connects outbound, forwards raw TCP and reports a real latency', async () => {
    const relay = await makeRelay();
    const echo = await startEcho('echo:');
    cleanups.push(() => echo.close());
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());
    const creds = generateTunnelCredentials();
    const statuses: TunnelStatus[] = [];

    const tunnel = await provider.createTunnel({
      serverId: 'srv-1',
      tunnelId: creds.tunnelId,
      token: creds.token,
      relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
      targetPort: echo.port,
      pingIntervalMs: 80,
      reconnect: { baseDelayMs: 100, maxDelayMs: 400, jitter: 0 },
      onStatus: (s) => statuses.push(s),
    });

    expect(tunnel.publicAddress).toBe(`127.0.0.1:${portOf(tunnel.publicAddress!)}`);
    expect(statuses.some((s) => s.state === 'connected')).toBe(true);
    expect(relay.tunnels()).toHaveLength(1);
    expect(relay.tunnels()[0]!.connected).toBe(true);

    const publicPort = portOf(tunnel.publicAddress!);
    const answer = await tcpExchange(publicPort, 'hello minecraft', 'echo:hello minecraft'.length);
    expect(answer.toString('utf8')).toBe('echo:hello minecraft');

    // Latency comes from real ping/pong frames on the control connection.
    await waitFor(async () => typeof (await provider.getStatus(creds.tunnelId)).latencyMs === 'number', 4000, 50);
    const status = await provider.getStatus(creds.tunnelId);
    expect(status.state).toBe('connected');
    expect(status.latencyMs).toBeGreaterThanOrEqual(0);
    expect(await provider.getPublicAddress(creds.tunnelId)).toBe(tunnel.publicAddress);

    // Stopping closes the public listener and the control connection.
    await provider.stopTunnel(creds.tunnelId);
    expect((await provider.getStatus(creds.tunnelId)).state).toBe('disconnected');
    expect(await provider.getPublicAddress(creds.tunnelId)).toBeNull();
    expect(await tcpClosed(publicPort)).toBe(true);
    await waitFor(() => relay.tunnels().every((t) => !t.connected), 3000, 50);
  });

  it('reconnects after the connection is lost and keeps the same public address', async () => {
    const relay = await makeRelay();
    const echo = await startEcho();
    cleanups.push(() => echo.close());
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());
    const creds = generateTunnelCredentials();
    const seen: TunnelStatus[] = [];
    const tunnel = await provider.createTunnel({
      serverId: 'srv-1',
      tunnelId: creds.tunnelId,
      token: creds.token,
      relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
      targetPort: echo.port,
      pingIntervalMs: 80,
      reconnect: { baseDelayMs: 120, maxDelayMs: 400, jitter: 0 },
      onStatus: (s) => seen.push(s),
    });
    const publicPort = portOf(tunnel.publicAddress!);

    relay.dropAgent(creds.tunnelId);
    await waitFor(() => seen.some((s) => s.state === 'reconnecting'), 3000, 20);
    const reconnecting = seen.find((s) => s.state === 'reconnecting')!;
    expect(reconnecting.reason).toBe('Tunnel connection lost');
    expect(reconnecting.nextRetryAt).toBeTruthy();

    await waitFor(async () => {
      const status = await provider.getStatus(creds.tunnelId);
      return status.state === 'connected' && seen.filter((s) => s.state === 'connected').length >= 2;
    }, 6000, 50);
    const status = await provider.getStatus(creds.tunnelId);
    expect(status.publicAddress).toBe(tunnel.publicAddress);
    const answer = await tcpExchange(publicPort, 'again', 'again'.length);
    expect(answer.toString('utf8')).toBe('again');
  });

  it('rejects a wrong token for an existing tunnel id without touching the real tunnel', async () => {
    const relay = await makeRelay();
    const echo = await startEcho('ok:');
    cleanups.push(() => echo.close());
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());
    const creds = generateTunnelCredentials();
    const tunnel = await provider.createTunnel({
      serverId: 'srv-1',
      tunnelId: creds.tunnelId,
      token: creds.token,
      relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
      targetPort: echo.port,
      reconnect: { baseDelayMs: 100, maxDelayMs: 300, jitter: 0, enabled: false },
    });

    const intruder = new NomaRelayTunnelProvider();
    cleanups.push(() => intruder.stopAll());
    await expect(
      intruder.createTunnel({
        serverId: 'srv-evil',
        tunnelId: creds.tunnelId,
        token: generateTunnelCredentials().token,
        relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
        targetPort: echo.port,
        reconnect: { enabled: false },
      }),
    ).rejects.toThrow(/not valid|refused/i);

    // The real tunnel still works and the relay never opened a second port for the tunnel id.
    const answer = await tcpExchange(portOf(tunnel.publicAddress!), 'x', 'ok:x'.length);
    expect(answer.toString('utf8')).toBe('ok:x');
    expect(relay.tunnels()).toHaveLength(1);
  });

  it('revokes a tunnel and keeps the revocation after a relay restart', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-relay-state-'));
    const stateFile = path.join(stateDir, 'relay-state.json');
    cleanups.push(() => fs.rm(stateDir, { recursive: true, force: true }));
    const relay = await makeRelay({ stateFile });
    const echo = await startEcho();
    cleanups.push(() => echo.close());
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());
    const creds = generateTunnelCredentials();
    const seen: TunnelStatus[] = [];
    const tunnel = await provider.createTunnel({
      serverId: 'srv-1',
      tunnelId: creds.tunnelId,
      token: creds.token,
      relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
      targetPort: echo.port,
      reconnect: { baseDelayMs: 100, maxDelayMs: 300, jitter: 0 },
      onStatus: (s) => seen.push(s),
    });
    const publicPort = portOf(tunnel.publicAddress!);

    // The relay state file stores only a hash, never the token or the tunnel secret.
    await waitFor(async () => fs.stat(stateFile).then(() => true, () => false), 3000, 50);
    const stored = await fs.readFile(stateFile, 'utf8');
    expect(stored).not.toContain(creds.token);
    expect(stored).toContain(creds.tunnelId);

    expect(relay.revoke(creds.tunnelId)).toBe(true);
    await waitFor(() => seen.some((s) => s.state === 'error' && s.revoked), 3000, 20);
    expect(await tcpClosed(publicPort)).toBe(true);
    // A revoked tunnel does not reconnect.
    await new Promise((r) => setTimeout(r, 500));
    const status = await provider.getStatus(creds.tunnelId);
    expect(status.state).toBe('error');
    expect(status.revoked).toBe(true);
    expect(status.reason).toBe('Tunnel revoked');

    // New connection attempts with the revoked credentials are refused.
    const retry = new NomaRelayTunnelProvider();
    cleanups.push(() => retry.stopAll());
    await expect(
      retry.createTunnel({
        serverId: 'srv-1',
        tunnelId: creds.tunnelId,
        token: creds.token,
        relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
        targetPort: echo.port,
        reconnect: { enabled: false },
      }),
    ).rejects.toThrow(/revoked/i);

    // A fresh key pair (credential rotation) works again.
    const fresh = generateTunnelCredentials();
    const tunnel2 = await retry.createTunnel({
      serverId: 'srv-1',
      tunnelId: fresh.tunnelId,
      token: fresh.token,
      relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
      targetPort: echo.port,
      reconnect: { enabled: false },
    });
    expect(tunnel2.publicAddress).toBeTruthy();
    await retry.stopTunnel(fresh.tunnelId);
    await provider.stopTunnel(creds.tunnelId);
    await relay.close();

    // Restart the relay with the same state file: the revoked tunnel stays revoked.
    const restarted = await startTunnelRelay({
      controlPort: 0,
      controlHost: '127.0.0.1',
      publicHost: '127.0.0.1',
      portRange: relay.portRange,
      stateFile,
    });
    cleanups.push(() => restarted.close());
    const after = new NomaRelayTunnelProvider();
    cleanups.push(() => after.stopAll());
    await expect(
      after.createTunnel({
        serverId: 'srv-1',
        tunnelId: creds.tunnelId,
        token: creds.token,
        relayUrl: `tcp://127.0.0.1:${restarted.controlPort}`,
        targetPort: echo.port,
        reconnect: { enabled: false },
      }),
    ).rejects.toThrow(/revoked/i);
  });

  it('keeps multiple servers on separate public ports and separate targets', async () => {
    const relay = await makeRelay();
    const echoA = await startEcho('A:');
    const echoB = await startEcho('B:');
    cleanups.push(() => echoA.close());
    cleanups.push(() => echoB.close());
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());

    const relayUrl = `tcp://127.0.0.1:${relay.controlPort}`;
    const credsA = generateTunnelCredentials();
    const credsB = generateTunnelCredentials();
    const tunnelA = await provider.createTunnel({ serverId: 'a', tunnelId: credsA.tunnelId, token: credsA.token, relayUrl, targetPort: echoA.port, reconnect: { enabled: false } });
    const tunnelB = await provider.createTunnel({ serverId: 'b', tunnelId: credsB.tunnelId, token: credsB.token, relayUrl, targetPort: echoB.port, reconnect: { enabled: false } });

    expect(tunnelA.publicAddress).not.toBe(tunnelB.publicAddress);
    const portA = portOf(tunnelA.publicAddress!);
    const portB = portOf(tunnelB.publicAddress!);
    expect((await tcpExchange(portA, 'ping', 'A:ping'.length)).toString('utf8')).toBe('A:ping');
    expect((await tcpExchange(portB, 'ping', 'B:ping'.length)).toString('utf8')).toBe('B:ping');

    await provider.stopTunnel(credsA.tunnelId);
    // Server B keeps working after server A stops.
    expect((await tcpExchange(portB, 'still here', 'B:still here'.length)).toString('utf8')).toBe('B:still here');
    expect(await tcpClosed(portA)).toBe(true);
    expect(relay.tunnels().find((t) => t.tunnelId === credsB.tunnelId)?.connected).toBe(true);
  });

  it('refuses to allocate a public port when the relay has none left', async () => {
    const onlyPort = await getFreePort();
    const relay = await makeRelay({ portRange: [onlyPort, onlyPort] });
    const echo = await startEcho();
    cleanups.push(() => echo.close());
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());
    const relayUrl = `tcp://127.0.0.1:${relay.controlPort}`;
    const first = await provider.createTunnel({
      serverId: 'a',
      tunnelId: generateTunnelCredentials().tunnelId,
      token: generateTunnelCredentials().token,
      relayUrl,
      targetPort: echo.port,
      reconnect: { enabled: false },
    });
    expect(portOf(first.publicAddress!)).toBe(onlyPort);
    const credsB = generateTunnelCredentials();
    await expect(
      provider.createTunnel({ serverId: 'b', tunnelId: credsB.tunnelId, token: credsB.token, relayUrl, targetPort: echo.port, reconnect: { enabled: false } }),
    ).rejects.toThrow(/no free public ports|could not open a public port/i);

    // A second relay that tries to use the same busy public port also refuses cleanly.
    const relay2 = await startTunnelRelay({ controlPort: 0, controlHost: '127.0.0.1', publicHost: '127.0.0.1', portRange: [onlyPort, onlyPort] });
    cleanups.push(() => relay2.close());
    const provider2 = new NomaRelayTunnelProvider();
    cleanups.push(() => provider2.stopAll());
    const credsC = generateTunnelCredentials();
    await expect(
      provider2.createTunnel({
        serverId: 'c',
        tunnelId: credsC.tunnelId,
        token: credsC.token,
        relayUrl: `tcp://127.0.0.1:${relay2.controlPort}`,
        targetPort: echo.port,
        reconnect: { enabled: false },
      }),
    ).rejects.toThrow(/no free public ports|could not open a public port/i);
  });

  it('enforces the per-tunnel connection limit', async () => {
    const relay = await makeRelay({ maxConnectionsPerTunnel: 1 });
    const echo = await startEcho('ok:');
    cleanups.push(() => echo.close());
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());
    const creds = generateTunnelCredentials();
    const tunnel = await provider.createTunnel({
      serverId: 'a',
      tunnelId: creds.tunnelId,
      token: creds.token,
      relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
      targetPort: echo.port,
      reconnect: { enabled: false },
    });
    const publicPort = portOf(tunnel.publicAddress!);
    const first = net.connect({ host: '127.0.0.1', port: publicPort });
    await new Promise<void>((resolve, reject) => {
      first.once('connect', () => resolve());
      first.once('error', reject);
    });
    first.write('one');
    await new Promise<void>((resolve) => first.once('data', () => resolve()));

    // Second connection is dropped by the relay while the first is active.
    expect(await tcpClosed(publicPort)).toBe(true);
    first.destroy();
    await waitFor(async () => (await provider.getStatus(creds.tunnelId)).activeStreams === 0, 3000, 50);
    // After the first connection closes, a new one is accepted again.
    const answer = await tcpExchange(publicPort, 'two', 'ok:two'.length);
    expect(answer.toString('utf8')).toBe('ok:two');
  });

  it('only forwards to the configured target port and rejects forged or broken frames', async () => {
    const relay = await makeRelay();
    const minecraftLike = await startEcho('MC:');
    const otherService = await startEcho('SECRET:');
    cleanups.push(() => minecraftLike.close());
    cleanups.push(() => otherService.close());
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());
    const creds = generateTunnelCredentials();
    const tunnel = await provider.createTunnel({
      serverId: 'a',
      tunnelId: creds.tunnelId,
      token: creds.token,
      relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
      targetPort: minecraftLike.port,
      reconnect: { enabled: false },
    });
    const publicPort = portOf(tunnel.publicAddress!);

    // A player connection reaches only the configured port; the other local listener sees nothing.
    const answer = await tcpExchange(publicPort, 'hi', 'MC:hi'.length);
    expect(answer.toString('utf8')).toBe('MC:hi');
    expect(otherService.accepted()).toBe(0);
    expect(minecraftLike.accepted()).toBe(1);

    // A client without the token cannot inject frames: bad key, then a garbage frame.
    const forged = generateTunnelCredentials();
    const raw = await sendHandshake(relay.controlPort, forged.tunnelId, forged.token);
    // Send a frame encrypted with a different key: the relay must drop the control connection.
    const wrongKey = deriveSessionKey(forged.tunnelId, generateTunnelCredentials().token);
    const bogus = encryptFrame(wrongKey, 0, Buffer.from(JSON.stringify({ t: 'close', sid: 1 }), 'utf8'));
    raw.write(bogus);
    await waitFor(() => relay.tunnels().find((t) => t.tunnelId === forged.tunnelId)?.connected === false, 3000, 50);
    raw.destroy();

    // The real tunnel is unaffected by the forged connection attempt.
    const again = await tcpExchange(publicPort, 'ok', 'MC:ok'.length);
    expect(again.toString('utf8')).toBe('MC:ok');
  });

  it('rate limits failed tunnel authentication and rejects malformed handshakes', async () => {
    const relay = await makeRelay({ maxFailedAuthPerMinutePerIp: 3 });
    const creds = generateTunnelCredentials();
    const provider = new NomaRelayTunnelProvider();
    cleanups.push(() => provider.stopAll());
    const echo = await startEcho();
    cleanups.push(() => echo.close());
    await provider.createTunnel({
      serverId: 'a',
      tunnelId: creds.tunnelId,
      token: creds.token,
      relayUrl: `tcp://127.0.0.1:${relay.controlPort}`,
      targetPort: echo.port,
      reconnect: { enabled: false },
    });

    const errors: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await sendHandshake(relay.controlPort, creds.tunnelId, generateTunnelCredentials().token);
      const rejection = readLine(s, 2000);
      try {
        const text = await rejection;
        errors.push((JSON.parse(text) as { error: string }).error);
      } catch {
        errors.push('CLOSED');
      }
      s.destroy();
    }
    expect(errors.slice(0, 3)).toEqual(['AUTH_FAILED', 'AUTH_FAILED', 'AUTH_FAILED']);
    expect(errors[3]).toBe('RATE_LIMITED');

    // Malformed handshakes are refused with a clear error.
    const bad = net.connect({ host: '127.0.0.1', port: relay.controlPort });
    await new Promise<void>((resolve) => bad.once('connect', () => resolve()));
    bad.write('not json\n');
    expect(JSON.parse(await readLine(bad)).error).toBe('BAD_HANDSHAKE');
    bad.destroy();
  });
});

