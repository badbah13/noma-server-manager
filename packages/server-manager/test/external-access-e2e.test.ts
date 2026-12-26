import { describe, expect, it, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createFakeServerContext } from './helpers';

const ROOT = path.resolve(__dirname, '../../..');
const CLI = path.join(ROOT, 'apps/cli/dist/noma.cjs');
const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  for (const fn of cleanups.reverse()) {
    try {
      await fn();
    } catch {
      /* ignore */
    }
  }
});

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

function startProcess(name: string, args: string[], waitFor: RegExp): Promise<{ proc: ChildProcess; output: () => string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        proc.kill();
        reject(new Error(`${name} did not start in time. Output:\n${out}`));
      }
    }, 20_000);
    const onData = (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (!done && waitFor.test(out)) {
        done = true;
        clearTimeout(timer);
        resolve({ proc, output: () => out });
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.once('exit', (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        reject(new Error(`${name} exited with code ${code}. Output:\n${out}`));
      }
    });
    cleanups.push(async () => {
      if (proc.exitCode === null) {
        proc.kill();
        await new Promise<void>((r) => {
          proc.once('exit', () => r());
          setTimeout(r, 1000);
        });
      }
    });
  });
}

function runProcess(args: string[], timeoutMs = 15_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    proc.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const TARGET_SOURCE = `
import net from 'node:net';
function varint(n) { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); }
function readVarint(buf, off) { let n = 0, shift = 0, i = off; for (;;) { const b = buf[i++]; n |= (b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7; } return [n, i]; }
const server = net.createServer((socket) => {
  let buf = Buffer.alloc(0);
  let handshakeDone = false;
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 1) return;
      let len, next;
      try { [len, next] = readVarint(buf, 0); } catch { return; }
      if (buf.length < next + len) return;
      const packet = buf.subarray(next, next + len);
      buf = buf.subarray(next + len);
      const [id] = readVarint(packet, 0);
      if (!handshakeDone && id === 0x00) { handshakeDone = true; continue; }
      if (handshakeDone && id === 0x00) {
        const json = JSON.stringify({ version: { name: 'Noma E2E 1.21.11', protocol: 772 }, players: { max: 20, online: 0 }, description: { text: 'Local E2E through relay' } });
        const data = Buffer.from(json, 'utf8');
        const payload = Buffer.concat([Buffer.from([0x00]), varint(data.length), data]);
        socket.write(Buffer.concat([varint(payload.length), payload]));
        socket.end();
        return;
      }
    }
  });
});
server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  process.stdout.write('TARGET_PORT=' + addr.port + '\\n');
});
`;

const CLIENT_SOURCE = `
import net from 'node:net';
function varint(n) { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); }
function readVarint(buf, off) { let n = 0, shift = 0, i = off; for (;;) { const b = buf[i++]; n |= (b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7; } return [n, i]; }
function mcString(s) { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varint(b.length), b]); }
const [host, portText] = process.argv.slice(2);
const port = Number(portText);
const socket = net.connect(port, host);
const timer = setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 12000);
let buf = Buffer.alloc(0);
let sent = false;
socket.on('connect', () => {
  const hostBuf = mcString(host);
  const handshake = Buffer.concat([Buffer.from([0x00]), varint(772), hostBuf, Buffer.from([(port >> 8) & 0xff, port & 0xff, 0x01])]);
  socket.write(Buffer.concat([varint(handshake.length), handshake]));
  socket.write(Buffer.from([0x01, 0x00]));
  sent = true;
});
socket.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  if (buf.length < 2) return;
  const [len, next] = readVarint(buf, 0);
  if (buf.length < next + len) return;
  const packet = buf.subarray(next, next + len);
  const [id, off] = readVarint(packet, 0);
  if (id !== 0x00) { console.error('BAD_ID'); process.exit(3); }
  const [slen, noff] = readVarint(packet, off);
  const json = packet.subarray(noff, noff + slen).toString('utf8');
  const parsed = JSON.parse(json);
  clearTimeout(timer);
  console.log('STATUS_OK ' + parsed.version.name + ' | ' + parsed.description.text);
  socket.end();
  process.exit(0);
});
socket.on('error', (e) => { clearTimeout(timer); console.error('ERR ' + e.code); process.exit(1); });
`;

async function getFreePortRange(count: number): Promise<[number, number]> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const base = 32000 + Math.floor(Math.random() * 20000);
    const servers: net.Server[] = [];
    let ok = true;
    for (let i = 0; i < count; i++) {
      const s = net.createServer();
      const bound = await new Promise<boolean>((resolve) => {
        s.once('error', () => resolve(false));
        s.listen(base + i, '127.0.0.1', () => resolve(true));
      });
      if (!bound) {
        ok = false;
        break;
      }
      servers.push(s);
    }
    await Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r()))));
    if (ok) return [base, base + count - 1];
  }
  throw new Error('No free port range found');
}

describe.skipIf(!fsSync.existsSync(CLI))('real local end-to-end: separate relay, probe, target and client processes', () => {
  it('forwards a Minecraft status handshake from an external client through the relay CLI to the target', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-e2e-'));
    cleanups.push(() => fs.rm(tmp, { recursive: true, force: true }));
    const targetScript = path.join(tmp, 'target.mjs');
    const clientScript = path.join(tmp, 'client.mjs');
    await fs.writeFile(targetScript, TARGET_SOURCE);
    await fs.writeFile(clientScript, CLIENT_SOURCE);

    // Separate process 1: the target "Minecraft" server speaking the status protocol.
    const target = await startProcess('target', [targetScript], /TARGET_PORT=\d+/);
    const targetPort = Number(/TARGET_PORT=(\d+)/.exec(target.output())![1]);
    // Separate process 2: Noma Relay from the built CLI, with its state file.
    const controlPort = await getFreePort();
    const [rangeStart, rangeEnd] = await getFreePortRange(4);
    const stateFile = path.join(tmp, 'relay-state.json');
    const relay = await startProcess(
      'relay',
      [CLI, '--data-dir', tmp, 'relay', 'serve', '--control-host', '127.0.0.1', '--control-port', String(controlPort), '--public-host', '127.0.0.1', '--public-advertise-host', '127.0.0.1', '--port-range', `${rangeStart}-${rangeEnd}`, '--state-file', stateFile],
      /Noma relay is running/,
    );
    // Separate process 3: the connectivity probe from the built CLI (private targets only for this local test).
    const probePort = await getFreePort();
    await startProcess(
      'probe',
      [CLI, '--data-dir', tmp, 'probe', 'serve', '--host', '127.0.0.1', '--port', String(probePort), '--allow-private-targets'],
      /Noma connectivity probe is listening/,
    );

    // Local public IP service for the test only.
    const ipServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('203.0.113.25\n');
    });
    await new Promise<void>((r) => ipServer.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => ipServer.close(() => r())));
    const ipAddr = ipServer.address();
    const ipUrl = `http://127.0.0.1:${typeof ipAddr === 'object' && ipAddr ? ipAddr.port : 0}`;

    const s = await createFakeServerContext({ externalAccess: { autoRefreshPublicIp: false } });
    if (!s) return;
    cleanups.push(() => s.cleanup());
    const { manager, server } = s;
    manager.store.updateServer(server.id, { port: targetPort });
    await manager.updateSettings({
      publicIpProviders: [ipUrl],
      tunnelRelayUrl: `tcp://127.0.0.1:${controlPort}`,
      connectivityProbeUrl: `http://127.0.0.1:${probePort}`,
      ipCheckIntervalMinutes: 60,
    });
    const ext = manager.externalAccess;
    await ext.updateConfig(server.id, { method: 'tunnel' });
    const view = await ext.connectTunnel(server.id);
    expect(view.connected).toBe(true);
    expect(view.tunnel.state).toBe('connected');
    expect(view.address?.kind).toBe('tunnel');
    const publicAddress = view.tunnel.publicAddress!;
    const colon = publicAddress.lastIndexOf(':');
    const pubHost = publicAddress.slice(0, colon);
    const pubPort = Number(publicAddress.slice(colon + 1));

    // Separate process 4: the external Minecraft client, doing a real status handshake via the relay.
    const client = await runProcess([clientScript, pubHost, String(pubPort)]);
    expect(client.stderr).not.toMatch(/ERR|TIMEOUT|BAD_ID/);
    expect(client.code).toBe(0);
    expect(client.stdout).toContain('STATUS_OK Noma E2E 1.21.11 | Local E2E through relay');

    // The real probe process, called by the app, also reaches the tunnel public address.
    const result = await ext.testExternalAccess(server.id);
    expect(result.status).toBe('reachable');
    expect(result.target).toBe(publicAddress);

    // Relay state holds only the token hash.
    const stateText = await fs.readFile(stateFile, 'utf8');
    const row = manager.store.getExternalAccessRow(server.id)!;
    expect(stateText).not.toContain('token"');
    expect(stateText).toContain(view.config.tunnelId!);
    expect(row.tunnelSecretEnc?.startsWith('enc:v1:')).toBe(true);
    const viewText = JSON.stringify(view);
    expect(viewText).not.toMatch(/"token"|"tunnelSecret"/);

    // Disconnect: the public port closes and a new external client cannot connect.
    const after = await ext.disconnectTunnel(server.id);
    expect(after.connected).toBe(false);
    const refused = await runProcess([clientScript, pubHost, String(pubPort)]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/ERR ECONNREFUSED/);
    expect(relay.output()).toMatch(/Noma relay is running/);
  }, 90_000);
});
