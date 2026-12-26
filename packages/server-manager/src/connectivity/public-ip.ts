import net from 'node:net';

/**
 * Public IP detection through configurable HTTPS services. No service is hardcoded in the logic:
 * the list comes from settings and can point at any endpoint that returns plain text or JSON.
 */

export interface PublicIpLookup {
  ip: string;
  /** Host name of the service that answered. */
  provider: string;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (net.isIP(ip) !== 4) return null;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts as [number, number, number, number];
}

/** True for addresses that can appear on the public internet (not private, loopback, CGNAT, link-local or reserved). */
export function isPublicIpv4(ip: string): boolean {
  const o = parseIpv4Octets(ip);
  if (!o) return false;
  const [a, b] = o;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT (RFC 6598)
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && o[2] === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a >= 224) return false; // multicast and reserved
  return true;
}

/** True for 100.64.0.0/10, the shared address space used by carrier-grade NAT. */
export function isCgnatIpv4(ip: string): boolean {
  const o = parseIpv4Octets(ip);
  if (!o) return false;
  return o[0] === 100 && o[1] >= 64 && o[1] <= 127;
}

export function isPrivateIpv4(ip: string): boolean {
  const o = parseIpv4Octets(ip);
  if (!o) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

/** True for IPv6 addresses that are globally routable (not loopback, link-local or unique local). */
export function isGlobalIpv6(ip: string): boolean {
  if (net.isIP(ip) !== 6) return false;
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return false;
  // Strip zone id if present.
  const addr = lower.split('%')[0] ?? lower;
  if (addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb')) return false; // fe80::/10
  if (addr.startsWith('fc') || addr.startsWith('fd')) return false; // fc00::/7
  if (addr.startsWith('ff')) return false; // multicast
  if (addr.startsWith('::ffff:')) {
    const mapped = addr.slice('::ffff:'.length);
    return net.isIP(mapped) === 4 && isPublicIpv4(mapped);
  }
  return true;
}

/** Extracts an IP address from a provider response (plain text or a small JSON object). */
export function parsePublicIpResponse(body: string, family: 'ipv4' | 'ipv6'): string | null {
  const text = body.trim();
  if (text.length === 0 || text.length > 4096) return null;
  let candidate: string | null = null;
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      for (const key of ['ip', 'address', 'origin', 'query']) {
        const value = parsed[key];
        if (typeof value === 'string' && value.trim().length > 0) {
          candidate = value.trim().split(',')[0]?.trim() ?? null;
          break;
        }
      }
    } catch {
      return null;
    }
  } else {
    candidate = text.split(/\s+/)[0] ?? null;
  }
  if (!candidate) return null;
  candidate = candidate.replace(/^\[|\]$/g, '');
  // Carrier-grade NAT addresses (100.64.0.0/10) are accepted: a service returning one is a real
  // indicator that the connection is behind CGNAT, which the recommendation uses.
  if (family === 'ipv4') return net.isIP(candidate) === 4 && (isPublicIpv4(candidate) || isCgnatIpv4(candidate)) ? candidate : null;
  return net.isIP(candidate) === 6 && isGlobalIpv6(candidate) ? candidate : null;
}

export function validateProviderUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Public IP service addresses must be full URLs, for example https://api.ipify.org.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Public IP service addresses must start with https:// (or http:// on this computer).');
  if (url.username || url.password) throw new Error('Do not put credentials in a public IP service address.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (url.protocol === 'http:' && !loopback) throw new Error('Public IP services must use https://.');
  return url;
}

export async function fetchPublicIp(
  providers: string[],
  family: 'ipv4' | 'ipv6',
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<PublicIpLookup> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 6000;
  if (!Array.isArray(providers) || providers.length === 0) {
    throw new Error('No public IP service is configured.');
  }
  const errors: string[] = [];
  for (const raw of providers.slice(0, 6)) {
    let url: URL;
    try {
      url = validateProviderUrl(raw);
    } catch (e) {
      errors.push(`${raw}: ${e instanceof Error ? e.message : 'not valid'}`);
      continue;
    }
    try {
      const res = await fetchImpl(url.toString(), {
        headers: { Accept: 'application/json, text/plain;q=0.9', 'User-Agent': 'Noma-Server-Manager' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      if (!res.ok) {
        errors.push(`${url.host}: HTTP ${res.status}`);
        continue;
      }
      const body = await res.text();
      const ip = parsePublicIpResponse(body, family);
      if (!ip) {
        errors.push(`${url.host}: no public ${family === 'ipv4' ? 'IPv4' : 'IPv6'} address in the answer`);
        continue;
      }
      return { ip, provider: url.hostname };
    } catch (e) {
      const name = (e as Error)?.name;
      errors.push(`${url.host}: ${name === 'TimeoutError' ? 'timed out' : e instanceof Error ? e.message : 'failed'}`);
    }
  }
  throw new Error(errors[0] ?? 'The public IP could not be detected.');
}
