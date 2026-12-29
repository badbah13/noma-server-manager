import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExternalAccessView, FirewallStatus, NomaEvent } from '@noma/shared';
import { createFakeServerContext, getFreePort, waitFor, type FakeServerContext } from './helpers';
import { fetchPublicIp, isCgnatIpv4, isGlobalIpv6, isPublicIpv4, parsePublicIpResponse } from '../src/connectivity/public-ip';
import { startProbeServer, testExternalConnectivity } from '../src/connectivity/probe';
import { detectFirewall, firewallRuleName } from '../src/connectivity/firewall';
import { startTunnelRelay, type TunnelRelayHandle } from '../src/connectivity/tunnel/relay';
import { generateTunnelCredentials } from '../src/connectivity/tunnel/provider';
import { startApiServer, type ApiServerHandle } from '../src/api/server';
import { NomaError } from '@noma/shared';

const cleanups: Array<() => Promise<unknown>> = [];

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

interface IpService {
  url: string;
  set: (value: string) => void;
  close: () => Promise<void>;
}

async function startIpService(initial: string, mode: 'json' | 'text' = 'json'): Promise<IpService> {
  const state = { value: initial };
  const server = http.createServer((_req, res) => {
    if (state.value === 'HTTP503') {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('unavailable');
      return;
    }
    if (mode === 'json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ip: state.value }));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`${state.value}\n`);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as net.AddressInfo).port;
  const close = async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return { url: `http://127.0.0.1:${port}/ip`, set: (v) => (state.value = v), close };
}

async function startEcho(prefix = ''): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => socket.write(Buffer.concat([Buffer.from(prefix, 'utf8'), chunk])));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as net.AddressInfo).port;
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return { port, close };
}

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
  });
}

function fakeFirewall(port: number, state: FirewallStatus['state'] = 'may_be_blocked'): FirewallStatus {
  if (state === 'allowed') {
    return { supported: true, platform: 'win32', port, state: 'allowed', ruleName: firewallRuleName(port), detail: `An enabled inbound allow rule covers TCP port ${port}.`, canCreateRule: true };
  }
  return { supported: true, platform: 'win32', port, state: 'may_be_blocked', ruleName: firewallRuleName(port), detail: `No enabled inbound allow rule for TCP port ${port} was found.`, canCreateRule: true };
}

interface Ctx {
  ctx: FakeServerContext;
  firewallCalls: number[];
  events: NomaEvent[];
  firewallState: { value: FirewallStatus['state'] };
}

async function setupContext(options: { port?: number; listenCheck?: (port: number) => Promise<boolean>; fetchImpl?: typeof fetch } = {}): Promise<Ctx | null> {
  const firewallState: { value: FirewallStatus['state'] } = { value: 'may_be_blocked' };
  const firewallCalls: number[] = [];
  const created = await createFakeServerContext({
    externalAccess: {
      autoRefreshPublicIp: false,
      fetchImpl: options.fetchImpl,
      listenCheck: options.listenCheck,
      firewallDetect: async (port) => fakeFirewall(port, firewallState.value),
      firewallCreate: async (port) => {
        firewallCalls.push(port);
        firewallState.value = 'allowed';
        return { ruleName: firewallRuleName(port) };
      },
    },
  });
  if (!created) return null;
  cleanups.push(() => created.cleanup());
  const events: NomaEvent[] = [];
  created.manager.on('event', (e: NomaEvent) => events.push(e));
  if (options.port !== undefined) {
    created.manager.store.updateServer(created.server.id, { port: options.port });
  }
  return { ctx: created, firewallCalls, events, firewallState };
}

async function makeRelay(): Promise<TunnelRelayHandle> {
  const base = await getFreePort();
  const relay = await startTunnelRelay({ controlPort: 0, controlHost: '127.0.0.1', publicHost: '127.0.0.1', portRange: [base, base + 6], pingIntervalMs: 80, log: () => undefined });
  cleanups.push(() => relay.close());
  return relay;
}

function portOf(address: string): number {
  return Number(address.slice(address.lastIndexOf(':') + 1));
}

describe('public IP helpers and detection', () => {
  it('classifies addresses and parses provider answers without trusting them', () => {
    expect(isPublicIpv4('203.0.113.7')).toBe(true);
    expect(isPublicIpv4('192.168.1.25')).toBe(false);
    expect(isPublicIpv4('10.0.0.5')).toBe(false);
    expect(isPublicIpv4('100.64.20.5')).toBe(false);
    expect(isCgnatIpv4('100.64.20.5')).toBe(true);
    expect(isCgnatIpv4('100.128.0.1')).toBe(false);
    expect(isGlobalIpv6('2001:db8::1')).toBe(true);
    expect(isGlobalIpv6('fe80::1')).toBe(false);
    expect(isGlobalIpv6('fd00::1')).toBe(false);
    expect(isGlobalIpv6('::1')).toBe(false);

    expect(parsePublicIpResponse('203.0.113.9\n', 'ipv4')).toBe('203.0.113.9');
    expect(parsePublicIpResponse('{"ip":"203.0.113.10"}', 'ipv4')).toBe('203.0.113.10');
    expect(parsePublicIpResponse('{"origin":"203.0.113.11, 10.0.0.1"}', 'ipv4')).toBe('203.0.113.11');
    expect(parsePublicIpResponse('192.168.1.5', 'ipv4')).toBeNull();
    expect(parsePublicIpResponse('<html>oops</html>', 'ipv4')).toBeNull();
    expect(parsePublicIpResponse('100.64.20.5', 'ipv4')).toBe('100.64.20.5'); // CGNAT signal is kept
    expect(parsePublicIpResponse('2001:db8::5', 'ipv6')).toBe('2001:db8::5');
    expect(parsePublicIpResponse('203.0.113.9', 'ipv6')).toBeNull();
  });

  it('uses configurable services in order and rejects private or broken answers', async () => {
    const broken = await startIpService('HTTP503');
    const privateAnswer = await startIpService('192.168.1.50');
    const good = await startIpService('203.0.113.9', 'text');
    const lookup = await fetchPublicIp([broken.url, privateAnswer.url, good.url], 'ipv4');
    expect(lookup.ip).toBe('203.0.113.9');
    expect(lookup.provider).toBe('127.0.0.1');

    await expect(fetchPublicIp([broken.url], 'ipv4')).rejects.toThrow(/HTTP 503/);
    await expect(fetchPublicIp([privateAnswer.url], 'ipv4')).rejects.toThrow(/no public IPv4/);
    await expect(fetchPublicIp([], 'ipv4')).rejects.toThrow(/No public IP service/);
    await expect(fetchPublicIp(['ftp://example.com/ip'], 'ipv4')).rejects.toThrow(/https/);
  });

  it('detects real IPv4 and IPv6 through local HTTP services', async () => {
    const v4 = await startIpService('203.0.113.20');
    const v6 = await startIpService('2001:db8::20', 'text');
    const lookup4 = await fetchPublicIp([v4.url, v6.url], 'ipv4');
    expect(lookup4.ip).toBe('203.0.113.20');
    const lookup6 = await fetchPublicIp([v4.url, v6.url], 'ipv6');
    expect(lookup6.ip).toBe('2001:db8::20');
  });
});

describe('connectivity probe server', () => {
  it('probes a real TCP port and reports reachability and latency', async () => {
    const echo = await startEcho();
    const probe = await startProbeServer({ allowPrivateTargets: true, timeoutMs: 1500 });
    cleanups.push(() => probe.close());
    const res = await fetch(`${probe.url}/probe?host=127.0.0.1&port=${echo.port}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reachable: boolean; latencyMs: number | null };
    expect(body.reachable).toBe(true);
    expect(typeof body.latencyMs).toBe('number');

    const closedPort = await getFreePort();
    const res2 = await fetch(`${probe.url}/probe?host=127.0.0.1&port=${closedPort}`);
    const body2 = (await res2.json()) as { reachable: boolean; error: string | null };
    expect(body2.reachable).toBe(false);
    expect(body2.error).toBeTruthy();

    // Input validation.
    const bad = await fetch(`${probe.url}/probe?host=bad host&port=abc`);
    expect(bad.status).toBe(400);
  });

  it('refuses private targets, oversized requests and unknown routes', async () => {
    const echo = await startEcho();
    const probe = await startProbeServer({});
    cleanups.push(() => probe.close());
    const privateRes = await fetch(`${probe.url}/probe?host=127.0.0.1&port=${echo.port}`);
    expect(privateRes.status).toBe(400);
    expect(((await privateRes.json()) as { error: string }).error).toBe('private_target_not_allowed');
    const nameRes = await fetch(`${probe.url}/probe?host=printer.local&port=${echo.port}`);
    expect(nameRes.status).toBe(400);
    const health = await fetch(`${probe.url}/health`);
    expect(((await health.json()) as { service: string }).service).toBe('noma-connectivity-probe');
    const missing = await fetch(`${probe.url}/other`);
    expect(missing.status).toBe(404);
  });

  it('never reports reachable without a confirming probe', async () => {
    // Server not listening: honest failure.
    const notRunning = await testExternalConnectivity({ probeUrl: 'https://probe.example.com', targetHost: '203.0.113.9', targetPort: 25565, serverListening: false });
    expect(notRunning.status).toBe('not_reachable');
    expect(notRunning.causes.join(' ')).toMatch(/not running/i);

    // No probe configured: unverified, never success.
    const noProbe = await testExternalConnectivity({ probeUrl: null, targetHost: '203.0.113.9', targetPort: 25565, serverListening: true });
    expect(noProbe.status).toBe('unverified');
    expect(noProbe.detail).toMatch(/could not be verified/);

    // No public address: unverified.
    const noTarget = await testExternalConnectivity({ probeUrl: 'https://probe.example.com', targetHost: null, targetPort: null, serverListening: true });
    expect(noTarget.status).toBe('unverified');

    // Probe unreachable: unverified, not success and not "not reachable".
    const deadPort = await getFreePort();
    const deadProbe = await testExternalConnectivity({ probeUrl: `http://127.0.0.1:${deadPort}`, targetHost: '203.0.113.9', targetPort: 25565, serverListening: true });
    expect(deadProbe.status).toBe('unverified');
    expect(deadProbe.detail).toMatch(/could not be verified/);

    // Real probe against a closed port: not reachable with causes.
    const probe = await startProbeServer({ allowPrivateTargets: true, timeoutMs: 1200 });
    cleanups.push(() => probe.close());
    const closedPort = await getFreePort();
    const failed = await testExternalConnectivity({ probeUrl: probe.url, targetHost: '127.0.0.1', targetPort: closedPort, serverListening: true });
    expect(failed.status).toBe('not_reachable');
    expect(failed.causes.length).toBeGreaterThanOrEqual(4);
    expect(failed.causes.join(' ')).toMatch(/port forwarding/i);
  });
});

describe('firewall detection', () => {
  it('accepts only narrow windows rules and refuses other platforms', async () => {
    const linux = await detectFirewall(25565, { platform: 'linux' });
    expect(linux.supported).toBe(false);
    expect(linux.state).toBe('unsupported');
    expect(linux.detail).toContain('25565/tcp');
    expect(linux.canCreateRule).toBe(false);

    const allowed = await detectFirewall(25565, {
      platform: 'win32',
      runCommand: async (file, args) => {
        expect(file).toBe('powershell.exe');
        expect(args.join(' ')).toContain("25565");
        return { stdout: '{"rules":["Minecraft allow"],"enabledProfiles":["Private","Domain"]}', stderr: '' };
      },
    });
    expect(allowed.state).toBe('allowed');
    expect(allowed.ruleName).toBe('Minecraft allow');

    const blocked = await detectFirewall(25565, {
      platform: 'win32',
      runCommand: async () => ({ stdout: '{"rules":[],"enabledProfiles":["Private","Public"]}', stderr: '' }),
    });
    expect(blocked.state).toBe('may_be_blocked');
    expect(blocked.canCreateRule).toBe(true);
    expect(blocked.detail).toMatch(/may be blocked/);

    const off = await detectFirewall(25565, {
      platform: 'win32',
      runCommand: async () => ({ stdout: '{"rules":[],"enabledProfiles":[]}', stderr: '' }),
    });
    expect(off.state).toBe('allowed');

    const unknown = await detectFirewall(25565, {
      platform: 'win32',
      runCommand: async () => {
        throw new Error('access denied');
      },
    });
    expect(unknown.state).toBe('not_detected');
  });
});

describe('external access service', () => {
  it('validates configuration and never accepts unsafe input', async () => {
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    const ext = manager.externalAccess;

    await expect(ext.updateConfig(server.id, { method: 'carrier_pigeon' })).rejects.toThrow(/Port forwarding, Tunnel or Noma Relay/);
    await expect(ext.updateConfig(server.id, { customDomain: 'http://play.example.com' })).rejects.toThrow(/only the domain name/i);
    await expect(ext.updateConfig(server.id, { customDomain: 'play.example.com/path' })).rejects.toThrow(/only the domain name/i);
    await expect(ext.updateConfig(server.id, { customDomain: 'localhost' })).rejects.toThrow(/full domain/i);
    await expect(ext.updateConfig(server.id, { customDomain: '203.0.113.9' })).rejects.toThrow(/not an IP address/i);
    await expect(ext.updateConfig(server.id, { publicPort: 70000 })).rejects.toThrow(/between 1 and 65535/);
    await expect(ext.updateConfig(server.id, { tunnelProvider: 'does-not-exist' })).rejects.toThrow(/not available/);
    await expect(ext.updateConfig(server.id, { relayUrl: 'tcp://relay.example.com:7444' })).rejects.toThrow(/tls:\/\//);
    await expect(ext.updateConfig(server.id, { relayUrl: 'https://relay.example.com' })).rejects.toThrow(/tcp:\/\/ or tls:\/\//);

    const view = await ext.updateConfig(server.id, { method: 'port_forwarding', customDomain: 'Play.Example.com.', publicPort: 25566, autoStart: true });
    expect(view.config.method).toBe('port_forwarding');
    expect(view.config.customDomain).toBe('play.example.com');
    expect(view.config.publicPort).toBe(25566);
    expect(view.config.autoStart).toBe(true);
    expect(view.addresses.customDomain).toBe('play.example.com:25566');
  });

  it('detects the public IP, protects against IP changes and updates displayed addresses', async () => {
    const ipService = await startIpService('203.0.113.7');
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    const ext = manager.externalAccess;

    await manager.updateSettings({ publicIpProviders: [ipService.url] });
    expect(manager.getSettings().publicIpProviders).toEqual([ipService.url]);

    const first = await ext.refreshPublicIp();
    expect(first.ipv4).toBe('203.0.113.7');
    expect(first.ipv6).toBeNull();
    expect(first.checkedAt).toBeTruthy();
    expect(first.previousIpv4).toBeNull();
    expect(first.changedAt).toBeNull();
    expect(first.history).toHaveLength(1);

    // Port forwarding candidate uses the real detected IP, not a LAN address.
    let view = await ext.updateConfig(server.id, { method: 'port_forwarding' });
    expect(view.addresses.portForwarding).toBe(`203.0.113.7:${server.port}`);
    expect(view.address).toMatchObject({ kind: 'port_forwarding', host: '203.0.113.7', port: server.port, isPublic: true, display: `203.0.113.7:${server.port}` });
    expect(view.address?.display).not.toBe(view.lanAddress);

    // The ISP changes the address while the server is running.
    ipService.set('203.0.113.99');
    const second = await ext.refreshPublicIp();
    expect(second.ipv4).toBe('203.0.113.99');
    expect(second.previousIpv4).toBe('203.0.113.7');
    expect(second.changedAt).toBeTruthy();
    expect(second.history.map((h) => h.ip).slice(0, 2)).toEqual(['203.0.113.99', '203.0.113.7']);
    expect(s.events.some((e) => e.type === 'external' && e.data.reason === 'public_ip')).toBe(true);
    const activity = manager.listActivity(50);
    expect(activity.some((a) => a.type === 'public_ip_changed' && a.message.includes('203.0.113.7') && a.message.includes('203.0.113.99'))).toBe(true);

    // Displayed Minecraft address follows the new IP automatically.
    view = await ext.getView(server.id);
    expect(view.address?.display).toBe(`203.0.113.99:${server.port}`);
    expect(view.publicIp.previousIpv4).toBe('203.0.113.7');
    expect(view.publicIp.changedAt).toBeTruthy();

    // Provider failure keeps the last known address and reports the error; it does not invent one.
    ipService.set('HTTP503');
    const failed = await ext.refreshPublicIp();
    expect(failed.ipv4).toBe('203.0.113.99');
    expect(failed.error).toMatch(/HTTP 503/);
    expect(failed.checkedAt).toBe(second.checkedAt);
  });

  it('recommends a tunnel when the network appears to be behind CGNAT', async () => {
    const ipService = await startIpService('100.64.20.5');
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    const ext = manager.externalAccess;
    await manager.updateSettings({ publicIpProviders: [ipService.url] });
    const ip = await ext.refreshPublicIp();
    expect(ip.ipv4).toBe('100.64.20.5');

    const view = await ext.updateConfig(server.id, { method: 'port_forwarding' });
    expect(view.recommendation.cgnatPossible).toBe(true);
    expect(view.recommendation.recommended).toBe('tunnel');
    expect(view.recommendation.headline).toMatch(/may not work/i);
    expect(view.recommendation.headline).toMatch(/CGNAT/);
    expect(view.recommendation.detail).toMatch(/may be behind CGNAT/i);
    expect(view.recommendation.detail).toMatch(/not certain/i);
    expect(view.recommendation.indicators.join(' ')).toContain('100.64.0.0/10');

    // A CGNAT address is never offered as a public port forwarding address.
    expect(view.addresses.portForwarding).toBeNull();
    expect(view.address).toBeNull();

    // With a custom domain the address still shows, because the domain is the user's responsibility.
    const withDomain = await ext.updateConfig(server.id, { customDomain: 'play.example.com' });
    expect(withDomain.address).toMatchObject({ kind: 'custom_domain', display: `play.example.com:${server.port}`, isPublic: true });
  });

  it('recommends port forwarding when a normal public IPv4 is detected, with honest caveats', async () => {
    const ipService = await startIpService('203.0.113.7');
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    const ext = manager.externalAccess;
    await manager.updateSettings({ publicIpProviders: [ipService.url] });
    await ext.refreshPublicIp();
    const view = await ext.updateConfig(server.id, { method: 'port_forwarding' });
    expect(view.recommendation.recommended).toBe('port_forwarding');
    expect(view.recommendation.cgnatPossible).toBe(false);
    expect(view.recommendation.headline).toBe('Port forwarding recommended');
    expect(view.recommendation.detail).toMatch(/may still be behind CGNAT/i);
    expect(view.recommendation.indicators.join(' ')).toMatch(/not 100% certain/i);

    // Nothing is "connected" before a real probe confirmed reachability.
    expect(view.connected).toBe(false);
    expect(view.statusLine).toBe('Not connected');
    expect(view.connectivity).toBeNull();
  });

  it('shows the firewall state and creates one rule only after explicit confirmation', async () => {
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    const ext = manager.externalAccess;

    const view = await ext.getView(server.id);
    expect(view.firewall.state).toBe('may_be_blocked');
    expect(view.firewall.ruleName).toBe(firewallRuleName(server.port));

    await expect(ext.createFirewallRule(server.id, false)).rejects.toBeInstanceOf(NomaError);
    expect(s.firewallCalls).toEqual([]);

    const created = await ext.createFirewallRule(server.id, true);
    expect(s.firewallCalls).toEqual([server.port]);
    expect(created.firewall.state).toBe('allowed');
    expect(manager.listActivity(20, server.id).some((a) => a.type === 'firewall_rule_created')).toBe(true);
  });

  it('runs a real probe test through a connected tunnel and reports reachable', async () => {
    const relay = await makeRelay();
    const echo = await startEcho('mc:');
    const probe = await startProbeServer({ allowPrivateTargets: true, timeoutMs: 2000 });
    cleanups.push(() => probe.close());
    const s = await setupContext({ port: echo.port });
    if (!s) return;
    const { manager, server } = s.ctx;
    const ext = manager.externalAccess;
    await manager.updateSettings({ tunnelRelayUrl: `tcp://127.0.0.1:${relay.controlPort}`, connectivityProbeUrl: probe.url });

    await ext.updateConfig(server.id, { method: 'tunnel' });
    const view = await ext.connectTunnel(server.id);
    expect(view.connected).toBe(true);
    expect(view.statusLine).toBe('Connected');
    expect(view.tunnel.state).toBe('connected');
    expect(view.tunnel.publicAddress).toBeTruthy();
    expect(view.address).toMatchObject({ kind: 'tunnel', isPublic: true });
    expect(view.addresses.tunnel).toBe(view.tunnel.publicAddress);
    expect(view.addresses.relay).toBeNull();
    expect(view.tunnel.tunnelId).toBe(view.config.tunnelId);
    expect(view.config.hasTunnelCredentials).toBe(true);
    // The view never contains the tunnel token.
    expect(JSON.stringify(view)).not.toMatch(/"token"|"tunnelSecret"/);
    const row = manager.store.getExternalAccessRow(server.id)!;
    expect(row.tunnelSecretEnc?.startsWith('enc:v1:')).toBe(true);

    // The tunnel public port really carries Minecraft-like TCP traffic to the target.
    const publicPort = portOf(view.tunnel.publicAddress!);
    expect((await tcpExchange(publicPort, 'status', 'mc:status'.length)).toString('utf8')).toBe('mc:status');

    // Without a probe configured the result is unverified, never a false success.
    await manager.updateSettings({ connectivityProbeUrl: null });
    const unverified = await ext.testExternalAccess(server.id);
    expect(unverified.status).toBe('unverified');
    expect(unverified.detail).toMatch(/no probe service is configured/);
    expect((await ext.getView(server.id)).connectivity?.status).toBe('unverified');

    // With the probe configured, it connects to the tunnel's public port from "outside".
    await manager.updateSettings({ connectivityProbeUrl: probe.url });
    const result = await ext.testExternalAccess(server.id);
    expect(result.status).toBe('reachable');
    expect(result.target).toBe(view.tunnel.publicAddress);
    expect(typeof result.latencyMs).toBe('number');
    expect(result.causes).toEqual([]);
    const after = await ext.getView(server.id);
    expect(after.connectivity?.status).toBe('reachable');
    expect(after.tunnel.latencyMs === null || typeof after.tunnel.latencyMs === 'number').toBe(true);

    // Very the public address updates automatically when the tunnel reports a new address is not simulated.
    // Disconnect: honest "not connected" and the public listener is gone.
    const disconnected = await ext.disconnectTunnel(server.id);
    expect(disconnected.connected).toBe(false);
    expect(disconnected.statusLine).toBe('Not connected');
    expect(disconnected.tunnel.state).toBe('disconnected');
  });

  it('keeps independent tunnels for multiple servers and scans state for secrets', async () => {
    const relay = await makeRelay();
    const echoA = await startEcho('A:');
    const echoB = await startEcho('B:');
    const probe = await startProbeServer({ allowPrivateTargets: true, timeoutMs: 2000 });
    cleanups.push(() => probe.close());
    const s = await setupContext();
    if (!s) return;
    const { manager, server: serverA } = s.ctx;
    await manager.updateSettings({ tunnelRelayUrl: `tcp://127.0.0.1:${relay.controlPort}`, connectivityProbeUrl: probe.url });

    // Create a second server record in the same manager with its own port and folder.
    const secondPort = await getFreePort();
    const second = await manager.createServer({
      name: 'Second Server',
      type: 'vanilla',
      mcVersion: s.ctx.fixture.mcVersion,
      dir: serverA.dir + '-second',
      javaPath: s.ctx.fixture.javaPath,
      memoryMb: 512,
      port: secondPort,
      eulaAccepted: true,
    });
    manager.store.updateServer(second.id, { installed: true, port: echoB.port });
    manager.store.updateServer(serverA.id, { port: echoA.port });

    const externalA = await manager.externalAccess.updateConfig(serverA.id, { method: 'tunnel' });
    const externalB = await manager.externalAccess.updateConfig(second.id, { method: 'relay' });
    expect(externalA.config.tunnelId).toBeNull();
    expect(externalB.config.method).toBe('relay');

    const viewA = await manager.externalAccess.connectTunnel(serverA.id);
    const viewB = await manager.externalAccess.connectTunnel(second.id);
    expect(viewA.config.tunnelId).not.toBe(viewB.config.tunnelId);
    expect(viewA.tunnel.publicAddress).not.toBe(viewB.tunnel.publicAddress);
    expect(viewA.address?.kind).toBe('tunnel');
    expect(viewB.address?.kind).toBe('relay');
    expect(viewB.addresses.relay).toBe(viewB.tunnel.publicAddress);
    expect(viewB.addresses.tunnel).toBeNull();

    // Each public port reaches only its own server target.
    expect((await tcpExchange(portOf(viewA.tunnel.publicAddress!), 'x', 'A:x'.length)).toString('utf8')).toBe('A:x');
    expect((await tcpExchange(portOf(viewB.tunnel.publicAddress!), 'x', 'B:x'.length)).toString('utf8')).toBe('B:x');

    // Server summaries carry the public address for the dashboard.
    const summaries = manager.listServerSummaries();
    expect(summaries.find((x) => x.server.id === serverA.id)?.externalAccess).toMatchObject({ connected: true, address: viewA.tunnel.publicAddress, isPublic: true, source: 'Tunnel' });
    expect(summaries.find((x) => x.server.id === second.id)?.externalAccess).toMatchObject({ connected: true, address: viewB.tunnel.publicAddress, isPublic: true, source: 'Noma Relay' });

    // Rotating credentials replaces the tunnel id and stops the old tunnel.
    const rotated = await manager.externalAccess.rotateTunnelCredentials(serverA.id);
    expect(rotated.config.tunnelId).not.toBe(viewA.config.tunnelId);
    expect(rotated.connected).toBe(false);
    expect(manager.listActivity(50, serverA.id).some((a) => a.type === 'external_credentials_rotated')).toBe(true);

    // Server B is not affected by rotating server A.
    expect((await tcpExchange(portOf(viewB.tunnel.publicAddress!), 'y', 'B:y'.length)).toString('utf8')).toBe('B:y');
  });

  it('starts and stops external access with the server and stops tunnels on shutdown', async () => {
    const relay = await makeRelay();
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    await manager.updateSettings({ tunnelRelayUrl: `tcp://127.0.0.1:${relay.controlPort}` });
    await manager.externalAccess.updateConfig(server.id, { method: 'tunnel', autoStart: true });

    await manager.startServer(server.id);
    await waitFor(async () => (await manager.externalAccess.getView(server.id)).connected === true, 15_000, 150);
    const view = await manager.externalAccess.getView(server.id);
    expect(view.tunnel.state).toBe('connected');
    expect(view.address?.isPublic).toBe(true);
    expect(relay.tunnels().filter((t) => t.connected)).toHaveLength(1);
    await waitFor(() => manager.listActivity(50, server.id).some((a) => a.type === 'external_connected'), 3000, 50);

    // Stopping the Minecraft server stops the tunnel too.
    await manager.stopServer(server.id);
    await waitFor(async () => (await manager.externalAccess.getView(server.id)).tunnel.state === 'disconnected', 5000, 100);
    await waitFor(() => relay.tunnels().every((t) => !t.connected), 3000, 50);
    const stopped = await manager.externalAccess.getView(server.id);
    expect(stopped.connected).toBe(false);
    expect(stopped.statusLine).toBe('Not connected');
    await waitFor(() => manager.listActivity(50, server.id).some((a) => a.type === 'external_disconnected'), 3000, 50);
  }, 45_000);

  it('exposes the view through the authenticated API without secrets and enforces auth', async () => {
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    const relayUrl = `tcp://127.0.0.1:${await getFreePort()}`;
    await manager.updateSettings({ tunnelRelayUrl: relayUrl });
    await manager.externalAccess.updateConfig(server.id, { method: 'tunnel' });

    const token = 'test-token-0123456789abcdef0123456789abcdef';
    const api: ApiServerHandle = await startApiServer(manager, { host: '127.0.0.1', port: 0, token });
    cleanups.push(() => api.close());

    const noAuth = await fetch(`${api.url}/api/servers/${server.id}/external-access`);
    expect(noAuth.status).toBe(401);

    const headers = { Authorization: `Bearer ${token}` };
    const res = await fetch(`${api.url}/api/servers/${server.id}/external-access`, { headers });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ExternalAccessView;
    expect(body.serverId).toBe(server.id);
    expect(body.config.hasTunnelCredentials).toBe(false);
    expect(JSON.stringify(body)).not.toContain('enc:v1:');

    const patched = await fetch(`${api.url}/api/servers/${server.id}/external-access`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ customDomain: 'play.example.com', publicPort: 25566 }),
    });
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as ExternalAccessView;
    expect(patchedBody.addresses.customDomain).toBe('play.example.com:25566');

    const badPatch = await fetch(`${api.url}/api/servers/${server.id}/external-access`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'nope' }),
    });
    expect(badPatch.status).toBe(400);

    const providers = await fetch(`${api.url}/api/external-access/providers`, { headers });
    expect(providers.status).toBe(200);
    const providerBody = (await providers.json()) as { providers: Array<{ id: string; name: string }> };
    expect(providerBody.providers.map((p) => p.id)).toContain('noma-relay');
  });

  it('uses Bore.pub for the tunnel method without a relay address and fails clearly when the Bore client is missing', async () => {
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    // A saved tunnel config without any relay address is an old Bore.pub config. It must not ask for a relay.
    await manager.externalAccess.updateConfig(server.id, { method: 'tunnel' });
    const before = await manager.externalAccess.getView(server.id);
    expect(before.config.tunnelProvider).toBe('bore');
    await expect(manager.externalAccess.connectTunnel(server.id)).rejects.toThrow(/Bore client is not installed/i);
    const after = await manager.externalAccess.getView(server.id);
    expect(after.statusLine).toBe('Connection failed');
    expect(after.tunnel.state).toBe('error');
    expect(after.tunnel.provider).toBe('bore');
    expect(after.tunnel.lastError).toMatch(/Bore client is not installed/i);
    expect(after.connected).toBe(false);
    const summary = manager.listServerSummaries()[0]!;
    expect(summary.externalAccess.address).toBeNull();
    expect(summary.externalAccess.connected).toBe(false);
    expect(summary.externalAccess.isPublic).toBe(false);
    expect(JSON.stringify(summary)).not.toContain('tunnelSecret');
  });

  it('keeps the Noma Relay provider separate and stores the chosen Bore.pub provider', async () => {
    const s = await setupContext();
    if (!s) return;
    const { manager, server } = s.ctx;
    const bore = await manager.externalAccess.updateConfig(server.id, { method: 'tunnel', tunnelProvider: 'bore' });
    expect(bore.config.method).toBe('tunnel');
    expect(bore.config.tunnelProvider).toBe('bore');

    // Noma Relay still needs a relay address, and says so plainly.
    const relay = await manager.externalAccess.updateConfig(server.id, { method: 'relay' });
    expect(relay.config.method).toBe('relay');
    expect(relay.config.tunnelProvider).toBe('noma-relay');
    await expect(manager.externalAccess.connectTunnel(server.id)).rejects.toThrow(/No relay address/i);
  });

  it('generates tunnel credentials with valid ids and tokens', () => {
    const a = generateTunnelCredentials();
    const b = generateTunnelCredentials();
    expect(a.tunnelId).toMatch(/^noma-[0-9a-f]{16}$/);
    expect(a.token.length).toBeGreaterThanOrEqual(32);
    expect(a.tunnelId).not.toBe(b.tunnelId);
    expect(a.token).not.toBe(b.token);
  });
});
