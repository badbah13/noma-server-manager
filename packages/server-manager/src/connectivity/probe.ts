import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import type { ConnectivityTestResult } from '@noma/shared';
import { isPublicIpv4 } from './public-ip';

/**
 * Connectivity probe.
 *
 * A computer cannot reliably test its own internet reachability by connecting to itself. The
 * probe runs on a different machine on the internet (for example a small VPS) and tries to open
 * a TCP connection back to the Minecraft host's public address. Only then is the server shown
 * as publicly reachable. When no probe is configured or the probe cannot be reached, the result
 * is "unverified" - never a success.
 *
 * The probe server refuses to connect to private, loopback, link-local and CGNAT addresses, so
 * it cannot be abused as a scanner for internal networks. `allowPrivateTargets` exists only for
 * local development and tests.
 */

export interface ProbeServerOptions {
  host?: string;
  port?: number;
  /** Local testing only: allow targets in private ranges. Never enable on a public probe. */
  allowPrivateTargets?: boolean;
  timeoutMs?: number;
  requestsPerMinutePerIp?: number;
  log?: (message: string) => void;
}

export interface ProbeServerHandle {
  port: number;
  url: string;
  close(): Promise<void>;
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

export function isValidTargetHost(host: string): boolean {
  if (typeof host !== 'string' || host.length === 0 || host.length > 253) return false;
  if (net.isIP(host) !== 0) return true;
  if (host.startsWith('[') || host.endsWith(']')) return false;
  if (!/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(host)) return false;
  return host.includes('.');
}

/** True for addresses that must never be probed from a public probe. */
export function isForbiddenTargetAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !isPublicIpv4(address);
  if (family === 6) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice('::ffff:'.length);
      return net.isIP(mapped) !== 4 || !isPublicIpv4(mapped);
    }
    return false;
  }
  return true;
}

function connectOnce(address: string, port: number, timeoutMs: number): Promise<{ reachable: boolean; latencyMs: number | null; error: string | null }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host: address, port });
    let settled = false;
    const finish = (reachable: boolean, error: string | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ reachable, latencyMs: reachable ? Math.max(1, Date.now() - started) : null, error });
    };
    socket.setTimeout(timeoutMs, () => finish(false, 'timeout'));
    socket.once('connect', () => finish(true, null));
    socket.once('error', (e: NodeJS.ErrnoException) => finish(false, e.code || e.message || 'error'));
  });
}

export async function startProbeServer(options: ProbeServerOptions = {}): Promise<ProbeServerHandle> {
  const host = options.host ?? '127.0.0.1';
  const timeoutMs = options.timeoutMs ?? 5000;
  const allowPrivate = options.allowPrivateTargets === true;
  const limit = options.requestsPerMinutePerIp ?? 30;
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const log = options.log ?? (() => undefined);

  const server = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    void (async () => {
      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://probe.local');
      } catch {
        send(400, { error: 'bad_request' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        send(200, { ok: true, service: 'noma-connectivity-probe' });
        return;
      }
      if (req.method !== 'GET' || url.pathname !== '/probe') {
        send(404, { error: 'not_found' });
        return;
      }
      const ip = req.socket.remoteAddress ?? 'unknown';
      const now = Date.now();
      let bucket = buckets.get(ip);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + 60_000 };
        buckets.set(ip, bucket);
      }
      bucket.count++;
      if (bucket.count > limit) {
        res.setHeader('Retry-After', '60');
        send(429, { error: 'rate_limited' });
        return;
      }
      const targetHost = (url.searchParams.get('host') ?? '').trim();
      const port = Number(url.searchParams.get('port'));
      if (!isValidTargetHost(targetHost) || !Number.isInteger(port) || port < 1 || port > 65535) {
        send(400, { error: 'bad_target', message: 'Provide host and port.' });
        return;
      }
      if (net.isIP(targetHost) === 0 && /^(localhost|.*\.local|.*\.internal|.*\.home\.arpa)$/i.test(targetHost)) {
        send(400, { error: 'private_target_not_allowed', message: 'Private host names are not probed.' });
        return;
      }
      let addresses: string[];
      try {
        if (net.isIP(targetHost) !== 0) {
          addresses = [targetHost];
        } else {
          const lookups = await dns.lookup(targetHost, { all: true, verbatim: true });
          addresses = lookups.map((l) => l.address);
        }
      } catch (e) {
        send(200, { reachable: false, latencyMs: null, checkedAt: new Date().toISOString(), error: 'dns_failed', message: e instanceof Error ? e.message : 'name lookup failed' });
        return;
      }
      if (!allowPrivate && addresses.length > 0 && addresses.every((a) => isForbiddenTargetAddress(a))) {
        send(400, { error: 'private_target_not_allowed', message: 'The target address is not a public internet address.' });
        return;
      }
      if (!allowPrivate && addresses.some((a) => isForbiddenTargetAddress(a))) {
        send(400, { error: 'private_target_not_allowed', message: 'The target resolves to a private address.' });
        return;
      }
      const candidates = addresses.slice(0, 4);
      let lastError = 'unreachable';
      for (const address of candidates) {
        const result = await connectOnce(address, port, timeoutMs);
        if (result.reachable) {
          send(200, { reachable: true, latencyMs: result.latencyMs, checkedAt: new Date().toISOString() });
          return;
        }
        lastError = result.error ?? 'unreachable';
      }
      send(200, { reachable: false, latencyMs: null, checkedAt: new Date().toISOString(), error: lastError });
    })().catch((e) => {
      log(`Probe request failed: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal_error' }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: options.port ?? 0, host }, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port ?? 0;
  const urlHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, value] of buckets) if (value.resetAt <= now) buckets.delete(key);
  }, 60_000);
  cleanup.unref?.();
  return {
    port,
    url: `http://${urlHost}:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(cleanup);
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

const CAUSES = [
  'Port forwarding is missing on the router, or it points to a different local IP or port',
  'Windows Firewall or another firewall blocks the port',
  'Your network may be behind CGNAT or use an ISP restriction',
  'The public IP or domain in the address is not the current one',
  'The Minecraft server is not running or not listening on that port',
];

export function validateProbeUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('The probe address must be a full URL, for example https://probe.example.com.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The probe address must start with https://.');
  if (url.username || url.password) throw new Error('Do not put credentials in the probe address.');
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname.replace(/^\[|\]$/g, ''))) throw new Error('The probe address must use https://.');
  if (url.search || url.hash) throw new Error('The probe address must not contain a query or fragment.');
  return url;
}

export interface ProbeAnswer {
  reachable: boolean;
  latencyMs: number | null;
  error: string | null;
  message: string | null;
}

/** Asks the configured probe to connect to host:port from the internet. */
export async function runProbeCheck(
  probeUrl: string,
  host: string,
  port: number,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<ProbeAnswer> {
  const base = validateProbeUrl(probeUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = new URL(base.toString());
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/probe`;
  endpoint.searchParams.set('host', host);
  endpoint.searchParams.set('port', String(port));
  const res = await fetchImpl(endpoint.toString(), {
    headers: { Accept: 'application/json', 'User-Agent': 'Noma-Server-Manager' },
    signal: AbortSignal.timeout(options.timeoutMs ?? 12_000),
    redirect: 'error',
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (!res.ok) {
    const msg = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : `HTTP ${res.status}`;
    throw new Error(`The probe refused the check: ${msg}`);
  }
  if (typeof body.reachable !== 'boolean') throw new Error('The probe sent an unexpected answer.');
  return {
    reachable: body.reachable === true,
    latencyMs: typeof body.latencyMs === 'number' && Number.isFinite(body.latencyMs) ? body.latencyMs : null,
    error: typeof body.error === 'string' ? body.error : null,
    message: typeof body.message === 'string' ? body.message : null,
  };
}

/**
 * Full external connectivity test. Returns "unverified" whenever the check cannot be performed
 * (no probe configured, probe unreachable, invalid target). Never returns success without a
 * probe confirming the TCP connection from outside.
 */
export async function testExternalConnectivity(input: {
  probeUrl: string | null;
  targetHost: string | null;
  targetPort: number | null;
  serverListening: boolean;
  fetchImpl?: typeof fetch;
}): Promise<ConnectivityTestResult> {
  const checkedAt = new Date().toISOString();
  const target = input.targetHost && input.targetPort ? `${input.targetHost}:${input.targetPort}` : null;
  const unverified = (detail: string): ConnectivityTestResult => ({
    status: 'unverified',
    checkedAt,
    target,
    probeUrl: input.probeUrl,
    latencyMs: null,
    detail,
    causes: [],
  });
  if (!input.serverListening) {
    return {
      status: 'not_reachable',
      checkedAt,
      target,
      probeUrl: input.probeUrl,
      latencyMs: null,
      detail: 'The Minecraft server is not answering on its port. Start the server first.',
      causes: ['The Minecraft server is not running or not listening on that port'],
    };
  }
  if (!input.probeUrl) {
    return unverified('External connectivity could not be verified, because no probe service is configured. Set a probe address under Probe service to test from the internet.');
  }
  if (!target || !input.targetHost || (net.isIP(input.targetHost) === 0 && /^(localhost|.*\.local)$/i.test(input.targetHost))) {
    return unverified('External connectivity could not be verified, because there is no public address to test.');
  }
  // The probe decides whether the target is a public internet address; it refuses private and
  // CGNAT targets unless it runs in local test mode. A refusal is reported as unverified.
  try {
    const answer = await runProbeCheck(input.probeUrl, input.targetHost, input.targetPort ?? 0, { fetchImpl: input.fetchImpl });
    if (answer.reachable) {
      return {
        status: 'reachable',
        checkedAt,
        target,
        probeUrl: input.probeUrl,
        latencyMs: answer.latencyMs,
        detail: `The probe connected to ${target} from the internet${answer.latencyMs !== null ? ` in ${answer.latencyMs} ms` : ''}.`,
        causes: [],
      };
    }
    const causeText = answer.error ? ` (${answer.error})` : '';
    return {
      status: 'not_reachable',
      checkedAt,
      target,
      probeUrl: input.probeUrl,
      latencyMs: null,
      detail: `The probe could not connect to ${target}${causeText}.`,
      causes: [...CAUSES],
    };
  } catch (e) {
    const reason = e instanceof Error ? (e.name === 'TimeoutError' ? 'the request timed out' : e.message) : 'unknown error';
    return unverified(`External connectivity could not be verified, because the probe did not answer: ${reason}`);
  }
}
