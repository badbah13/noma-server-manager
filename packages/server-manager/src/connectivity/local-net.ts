import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import type { Ipv6Status, NetworkInterfaceInfo } from '@noma/shared';
import { isGlobalIpv6 } from './public-ip';

/** All non-internal IPv4 addresses of this computer, with the interface they belong to. */
export function listLanInterfaces(port = 0): NetworkInterfaceInfo[] {
  const out: NetworkInterfaceInfo[] = [];
  const interfaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(interfaces)) {
    for (const addr of addrs ?? []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      out.push({
        name: `${name} (${addr.address})`,
        interfaceName: name,
        address: addr.address,
        addressWithPort: port > 0 ? `${addr.address}:${port}` : addr.address,
        internal: false,
      });
    }
  }
  return out;
}

/** Picks a LAN address: the user's chosen interface, else the first private address, else the first. */
export function pickLanAddress(lan: NetworkInterfaceInfo[], preferredInterfaceName: string | null | undefined): NetworkInterfaceInfo | null {
  if (preferredInterfaceName) {
    const chosen = lan.find((l) => l.interfaceName === preferredInterfaceName || l.name === preferredInterfaceName);
    if (chosen) return chosen;
  }
  return (
    lan.find((l) => /^192\.168\./.test(l.address)) ??
    lan.find((l) => /^10\./.test(l.address)) ??
    lan.find((l) => /^172\.(1[6-9]|2\d|3[01])\./.test(l.address)) ??
    lan[0] ??
    null
  );
}

/** Global IPv6 addresses of this computer. available = at least one global address exists. */
export function readIpv6Status(): Ipv6Status {
  const addresses: string[] = [];
  const interfaces = os.networkInterfaces();
  for (const addrs of Object.values(interfaces)) {
    for (const addr of addrs ?? []) {
      if (addr.family !== 'IPv6' || addr.internal) continue;
      const bare = addr.address.split('%')[0] ?? addr.address;
      if (isGlobalIpv6(bare)) addresses.push(bare);
    }
  }
  return { available: addresses.length > 0, addresses: [...new Set(addresses)] };
}

/** True when something accepts connections on 127.0.0.1:port. Uses TCP by default; UDP is checked by trying to bind the port. */
export function isPortListening(port: number, host = '127.0.0.1', timeoutMs = 1200, protocol: 'tcp' | 'udp' = 'tcp'): Promise<boolean> {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      resolve(false);
      return;
    }
    if (protocol === 'udp') {
      const sock = dgram.createSocket({ type: host.includes(':') ? 'udp6' : 'udp4', reuseAddr: false });
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        try { sock.close(); } catch { /* ignore */ }
        resolve(ok);
      };
      sock.once('error', (e: NodeJS.ErrnoException) => finish(e.code === 'EADDRINUSE'));
      try {
        sock.bind({ port, address: host === '127.0.0.1' ? '0.0.0.0' : host, exclusive: true }, () => finish(false));
      } catch {
        finish(false);
      }
      setTimeout(() => finish(false), timeoutMs).unref?.();
      return;
    }
    const socket = net.connect({ port, host });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}
