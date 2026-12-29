import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildRepairPlan, REPAIR_REFUSED_DATA_MESSAGE } from '@noma/shared';
import { RepairError, downloadInstaller, findRepairRelease } from '../src/repair-core';
import { prepareDaemonRuntime } from '../src/runtime';

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function releasePayload() {
  const asset = (name: string) => ({
    name,
    browser_download_url: `https://github.com/badbah13/noma-server-manager/releases/download/v1.0.4/${encodeURIComponent(name)}`,
    size: 12000,
  });
  return [
    {
      tag_name: 'v1.0.5',
      name: 'Noma Server Manager 1.0.5',
      body: 'Newer',
      html_url: 'https://github.com/badbah13/noma-server-manager/releases/tag/v1.0.5',
      draft: false,
      assets: [asset('Noma Server Manager Setup 1.0.5.exe')],
    },
    {
      tag_name: 'v1.0.4',
      name: 'Noma Server Manager 1.0.4',
      body: 'Current',
      html_url: 'https://github.com/badbah13/noma-server-manager/releases/tag/v1.0.4',
      draft: false,
      assets: [asset('Noma-Server-Manager-1.0.4-portable.exe'), asset('Noma Server Manager Setup 1.0.4.exe')],
    },
    {
      tag_name: 'v1.0.4',
      name: 'Draft copy',
      body: 'Draft',
      html_url: 'https://github.com/badbah13/noma-server-manager/releases/tag/v1.0.4',
      draft: true,
      assets: [asset('Noma Server Manager Setup 1.0.4.exe')],
    },
  ];
}

describe('repair release lookup', () => {
  it('returns the exact installed version and its Setup exe', async () => {
    const fetchMock = (async () => new Response(JSON.stringify(releasePayload()), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const release = await findRepairRelease('1.0.4', fetchMock);
    expect(release.version).toBe('1.0.4');
    expect(release.downloadUrl).toContain('Setup');
    expect(release.downloadBytes).toBe(12000);
  });

  it('explains plainly when the exact release is missing and marks it not found', async () => {
    const fetchMock = (async () => new Response(JSON.stringify(releasePayload()), { status: 200 })) as unknown as typeof fetch;
    await expect(findRepairRelease('1.0.9', fetchMock)).rejects.toMatchObject({ notFound: true, message: 'No GitHub release was found for version 1.0.9.' });
  });

  it('explains when the release has no Setup exe', async () => {
    const releases = releasePayload().map((r) => (r.tag_name === 'v1.0.4' ? { ...r, assets: [r.assets[0]] } : r));
    const fetchMock = (async () => new Response(JSON.stringify(releases), { status: 200 })) as unknown as typeof fetch;
    await expect(findRepairRelease('1.0.4', fetchMock)).rejects.toMatchObject({ notFound: true, message: 'The GitHub release for version 1.0.4 has no Windows Setup installer.' });
  });

  it('reports network failures with a clear retry message', async () => {
    const fetchMock = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(findRepairRelease('1.0.4', fetchMock)).rejects.toThrow(/Could not reach GitHub/);
  });
});

describe('repair download safety and progress', () => {
  function installerFetch(chunks: Uint8Array[], total = chunks.reduce((n, c) => n + c.byteLength, 0), status = 200): typeof fetch {
    return (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      });
      return new Response(stream, { status, headers: { 'content-length': String(total) } });
    }) as unknown as typeof fetch;
  }

  it('downloads to staging with percent progress and leaves user data byte-for-byte unchanged', async () => {
    const root = await tempDir('noma-repair-root-');
    const localAppData = path.join(root, 'Local');
    const dataDir = path.join(root, 'Roaming', 'NomaServerManager');
    const installDir = path.join(root, 'Local', 'Programs', 'Noma Server Manager');
    await fs.mkdir(path.join(dataDir, 'servers', 'srv_1', 'world'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'backups'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'noma.db'), 'database bytes');
    await fs.writeFile(path.join(dataDir, 'settings-theme.txt'), 'midnight');
    await fs.writeFile(path.join(dataDir, 'servers', 'srv_1', 'server.properties'), 'motd=Keep Me\n');
    await fs.writeFile(path.join(dataDir, 'servers', 'srv_1', 'world', 'level.dat'), 'world');
    const before = new Map<string, Buffer>();
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else before.set(full, await fs.readFile(full));
      }
    };
    await walk(dataDir);

    const plan = buildRepairPlan({ localAppData, dataDir, installDir, version: '1.0.4' });
    expect(plan.installerPath.startsWith(dataDir)).toBe(false);
    const installerBytes = new Uint8Array(10_000);
    installerBytes.set([0x4d, 0x5a]); // "MZ"
    for (let i = 2; i < installerBytes.length; i++) installerBytes[i] = i % 251;
    const chunks = Array.from({ length: 10 }, (_, i) => installerBytes.slice(i * 1000, (i + 1) * 1000));
    const progress: Array<number | null> = [];
    const result = await downloadInstaller({
      url: 'https://github.com/badbah13/noma-server-manager/releases/download/v1.0.4/Setup.exe',
      destPath: plan.installerPath,
      dataDir: plan.dataDir,
      fetchImpl: installerFetch(chunks),
      onProgress: (percent) => progress.push(percent),
    });
    expect(result.bytes).toBe(10_000);
    expect(progress[0]).toBe(10);
    expect(progress[progress.length - 1]).toBe(100);
    expect(Math.max(...progress.filter((p): p is number => p !== null))).toBe(100);
    const saved = await fs.readFile(plan.installerPath);
    expect(saved.byteLength).toBe(10_000);
    expect(saved.subarray(0, 2).toString('latin1')).toBe('MZ');

    // The data folder must have exactly the same files with the same bytes, and no extra files.
    const after = new Map<string, Buffer>();
    await (async () => {
      const scan = async (dir: string): Promise<void> => {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await scan(full);
          else after.set(full, await fs.readFile(full));
        }
      };
      await scan(dataDir);
    })();
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [file, bytes] of before) {
      expect(after.get(file)?.equals(bytes)).toBe(true);
    }
  });

  it('refuses to download into the user data folder', async () => {
    const root = await tempDir('noma-repair-refuse-');
    const dataDir = path.join(root, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    await expect(
      downloadInstaller({
        url: 'https://github.com/badbah13/noma-server-manager/releases/download/v1.0.4/Setup.exe',
        destPath: path.join(dataDir, 'Setup.exe'),
        dataDir,
        fetchImpl: installerFetch([new Uint8Array([0x4d, 0x5a, 1, 2])]),
      }),
    ).rejects.toThrow(REPAIR_REFUSED_DATA_MESSAGE);
  });

  it('rejects a file that is not a Windows installer and removes the partial download', async () => {
    const root = await tempDir('noma-repair-bad-');
    const plan = buildRepairPlan({ localAppData: path.join(root, 'Local'), dataDir: path.join(root, 'data'), installDir: path.join(root, 'Local', 'Programs', 'Noma Server Manager'), version: '1.0.4' });
    await expect(
      downloadInstaller({
        url: 'https://github.com/badbah13/noma-server-manager/releases/download/v1.0.4/Setup.exe',
        destPath: plan.installerPath,
        dataDir: plan.dataDir,
        fetchImpl: installerFetch([new TextEncoder().encode('not an exe')]),
      }),
    ).rejects.toBeInstanceOf(RepairError);
    await expect(fs.access(plan.installerPath)).rejects.toThrow();
    await expect(fs.access(`${plan.installerPath}.part`)).rejects.toThrow();
  });

  it('rejects non-GitHub download URLs', async () => {
    const root = await tempDir('noma-repair-url-');
    await expect(
      downloadInstaller({
        url: 'https://evil.example/Setup.exe',
        destPath: path.join(root, 'Setup.exe'),
        dataDir: path.join(root, 'data'),
      }),
    ).rejects.toThrow(/not GitHub/);
  });
});

describe('background service runtime preparation', () => {
  it('copies the runtime outside the data and install folders and reuses it', async () => {
    const root = await tempDir('noma-runtime-');
    const localAppData = path.join(root, 'Local');
    const dataDir = path.join(root, 'Roaming', 'NomaServerManager');
    const srcExe = path.join(root, 'installed', 'Noma Server Manager.exe');
    const srcDaemon = path.join(root, 'installed', 'daemon.cjs');
    const srcWasm = path.join(root, 'installed', 'sql-wasm.wasm');
    await fs.mkdir(path.dirname(srcExe), { recursive: true });
    await fs.writeFile(srcExe, 'electron-exe-bytes');
    await fs.writeFile(srcDaemon, 'console.log("daemon v1")');
    await fs.writeFile(srcWasm, 'wasm-bytes');
    const supportFiles = ['icudtl.dat', 'v8_context_snapshot.bin', 'snapshot_blob.bin'];
    for (const name of supportFiles) {
      await fs.writeFile(path.join(root, 'installed', name), `${name}-bytes`);
    }

    const runtime = prepareDaemonRuntime({ localAppData, version: '1.0.4', exePath: srcExe, daemonEntry: srcDaemon, wasmPath: srcWasm });
    expect(runtime.dir.startsWith(dataDir)).toBe(false);
    expect(runtime.dir.startsWith(path.join(root, 'installed'))).toBe(false);
    expect(runtime.command).not.toBe(srcExe);
    expect(await fs.readFile(runtime.command, 'utf8')).toBe('electron-exe-bytes');
    expect(await fs.readFile(runtime.entryPath, 'utf8')).toBe('console.log("daemon v1")');
    expect(await fs.readFile(runtime.wasmPath, 'utf8')).toBe('wasm-bytes');
    for (const name of supportFiles) {
      expect(await fs.readFile(path.join(runtime.dir, name), 'utf8')).toBe(`${name}-bytes`);
    }

    // A later app start keeps the same executable and picks up a repaired daemon bundle.
    await fs.writeFile(srcDaemon, 'console.log("daemon v2")');
    const again = prepareDaemonRuntime({ localAppData, version: '1.0.4', exePath: srcExe, daemonEntry: srcDaemon, wasmPath: srcWasm });
    expect(again.command).toBe(runtime.command);
    expect(await fs.readFile(again.entryPath, 'utf8')).toBe('console.log("daemon v2")');
  });
});
