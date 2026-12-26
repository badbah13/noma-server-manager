import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import yazl from 'yazl';
import { detectJavaRuntimes, requiredJavaMajorFor } from '@noma/java';
import { ServerManager } from '../src/server-manager';
import type { ServerRecord } from '@noma/shared';

const execFileAsync = promisify(execFile);

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const wasmPath = path.join(repoRoot, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');

export function mcVersionForJava(major: number): string | null {
  if (major === 25) return '26.4.1';
  if (major === 21) return '1.21.11';
  if (major === 17) return '1.20.4';
  if (major === 8) return '1.16.5';
  return null;
}

export interface JavaFixture {
  javaPath: string;
  javacPath: string;
  mcVersion: string;
  major: number;
}

let javaFixturePromise: Promise<JavaFixture | null> | null = null;

/** Finds an installed JDK (needs javac) and a Minecraft version that matches its Java major. */
export function findJavaFixture(): Promise<JavaFixture | null> {
  if (!javaFixturePromise) {
    javaFixturePromise = (async () => {
      try {
        const runtimes = await detectJavaRuntimes();
        for (const rt of runtimes) {
          const mcVersion = mcVersionForJava(rt.major);
          if (!mcVersion) continue;
          if (requiredJavaMajorFor(mcVersion) !== rt.major) continue;
          const exe = process.platform === 'win32' ? 'javac.exe' : 'javac';
          const javacPath = path.join(path.dirname(rt.path), exe);
          try {
            await fs.access(javacPath);
            await execFileAsync(javacPath, ['-version'], { timeout: 15_000 });
            return { javaPath: rt.path, javacPath, mcVersion, major: rt.major };
          } catch {
            continue;
          }
        }
      } catch {
        // no Java
      }
      return null;
    })();
  }
  return javaFixturePromise;
}

let jarCache: { key: string; jar: Buffer } | null = null;

/** Compiles the fake Minecraft server and packs it as a runnable server.jar. */
export async function buildFakeServerJar(fixture: JavaFixture): Promise<Buffer> {
  const key = `${fixture.javacPath}`;
  if (jarCache && jarCache.key === key) return jarCache.jar;
  const srcDir = path.join(repoRoot, 'packages', 'server-manager', 'test', 'fixtures');
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-fake-build-'));
  try {
    await execFileAsync(fixture.javacPath, ['-d', work, path.join(srcDir, 'FakeMinecraftServer.java')], { timeout: 60_000 });
    const classFile = await fs.readFile(path.join(work, 'FakeMinecraftServer.class'));
    const zip = new yazl.ZipFile();
    zip.addBuffer(Buffer.from('Manifest-Version: 1.0\r\nMain-Class: FakeMinecraftServer\r\n\r\n', 'utf8'), 'META-INF/MANIFEST.MF');
    zip.addBuffer(Buffer.from(JSON.stringify({ id: fixture.mcVersion, name: fixture.mcVersion, java_version: fixture.major }), 'utf8'), 'version.json');
    zip.addBuffer(classFile, 'FakeMinecraftServer.class', { compress: false });
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
      zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
      zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
      zip.outputStream.on('error', reject);
    });
    zip.end();
    const jar = await done;
    jarCache = { key, jar };
    return jar;
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export async function createTempDir(prefix = 'noma-test-'): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export interface FakeServerContext {
  manager: ServerManager;
  server: ServerRecord;
  dir: string;
  dataDir: string;
  fixture: JavaFixture;
  cleanup: () => Promise<void>;
}

/** Creates a manager, a fake server folder with a runnable server.jar, and a server record. */
export async function createFakeServerContext(options: {
  memoryMb?: number;
  shutdownTimeoutSeconds?: number;
  autoRestart?: boolean;
  extraArgs?: string[];
  externalAccess?: import('../src/server-manager').ExternalAccessOverrides;
} = {}): Promise<FakeServerContext | null> {
  const fixture = await findJavaFixture();
  if (!fixture) return null;
  const jar = await buildFakeServerJar(fixture);
  const dataDir = await createTempDir('noma-data-');
  const dir = path.join(await createTempDir('noma-server-'), 'server');
  const manager = await ServerManager.create({
    dataDir,
    wasmPath,
    skipScheduler: true,
    appVersion: 'test',
    externalAccess: { autoRefreshPublicIp: false, ...(options.externalAccess ?? {}) },
  });
  // Point backups inside the data dir by default (the manager uses dataDir/backups/<id>).
  const port = await getFreePort();
  const server = await manager.createServer({
    name: 'Test Server',
    type: 'vanilla',
    mcVersion: fixture.mcVersion,
    dir,
    javaPath: fixture.javaPath,
    memoryMb: options.memoryMb ?? 512,
    port,
    eulaAccepted: true,
    autoRestart: options.autoRestart ?? false,
    shutdownTimeoutSeconds: options.shutdownTimeoutSeconds ?? 30,
  });
  await fs.writeFile(path.join(dir, 'server.jar'), jar);
  await fs.mkdir(path.join(dir, '.noma'), { recursive: true });
  await fs.writeFile(
    path.join(dir, '.noma', 'server.json'),
    JSON.stringify({
      schema: 1,
      type: 'vanilla',
      mcVersion: fixture.mcVersion,
      loaderVersion: null,
      build: null,
      installMethod: 'jar',
      jarFile: 'server.jar',
      argsFile: null,
      installedAt: new Date().toISOString(),
    }),
  );
  await fs.writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
  await fs.writeFile(path.join(dir, 'server.properties'), `motd=Test Server\nserver-port=${port}\nmax-players=20\nlevel-name=world\n`);
  await fs.writeFile(path.join(dir, 'whitelist.json'), '[]');
  await fs.writeFile(path.join(dir, 'ops.json'), '[]');
  await fs.writeFile(path.join(dir, 'banned-players.json'), '[]');
  await fs.writeFile(path.join(dir, 'usercache.json'), JSON.stringify([{ name: 'Alex', uuid: '11111111-1111-1111-1111-111111111111', expiresOn: '2030-01-01 00:00:00 +0000' }]));
  await fs.mkdir(path.join(dir, 'world', 'stats'), { recursive: true });
  await fs.writeFile(path.join(dir, 'world', 'level.dat'), 'fake level data');
  await fs.writeFile(
    path.join(dir, 'world', 'stats', '11111111-1111-1111-1111-111111111111.json'),
    JSON.stringify({ stats: { 'minecraft:custom': { 'minecraft:play_time': 72000 } } }),
  );
  manager.store.updateServer(server.id, { installed: true });
  const updated = manager.getServer(server.id);
  const cleanup = async () => {
    try {
      await manager.shutdown();
    } catch {
      // ignore
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(path.dirname(dir), { recursive: true, force: true }).catch(() => undefined);
  };
  return { manager, server: updated, dir, dataDir, fixture, cleanup };
}

export async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 10_000, intervalMs = 100): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
