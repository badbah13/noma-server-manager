import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareDaemonRuntime } from '../src/runtime';

const temps: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('desktop daemon runtime copy', () => {
  it('copies the Electron support files needed for the service executable to run', () => {
    const installDir = tempDir('noma-install-');
    const localAppData = tempDir('noma-local-');
    const sourceDir = tempDir('noma-source-');
    fs.writeFileSync(path.join(installDir, 'Noma Server Manager.exe'), 'exe-bytes');
    fs.writeFileSync(path.join(installDir, 'icudtl.dat'), 'icu-bytes');
    fs.writeFileSync(path.join(installDir, 'v8_context_snapshot.bin'), 'v8-bytes');
    fs.writeFileSync(path.join(installDir, 'snapshot_blob.bin'), 'snapshot-bytes');
    fs.writeFileSync(path.join(installDir, 'resources.pak'), 'not-needed');
    fs.writeFileSync(path.join(sourceDir, 'daemon.cjs'), 'daemon');
    fs.writeFileSync(path.join(sourceDir, 'sql-wasm.wasm'), 'wasm');

    const runtime = prepareDaemonRuntime({
      localAppData,
      version: '1.0.4',
      exePath: path.join(installDir, 'Noma Server Manager.exe'),
      daemonEntry: path.join(sourceDir, 'daemon.cjs'),
      wasmPath: path.join(sourceDir, 'sql-wasm.wasm'),
    });

    expect(path.basename(runtime.command)).toBe('NomaRuntime.exe');
    expect(fs.readFileSync(path.join(runtime.dir, 'icudtl.dat'), 'utf8')).toBe('icu-bytes');
    expect(fs.readFileSync(path.join(runtime.dir, 'v8_context_snapshot.bin'), 'utf8')).toBe('v8-bytes');
    expect(fs.readFileSync(path.join(runtime.dir, 'snapshot_blob.bin'), 'utf8')).toBe('snapshot-bytes');
    expect(fs.existsSync(path.join(runtime.dir, 'resources.pak'))).toBe(false);
    expect(fs.readFileSync(runtime.entryPath, 'utf8')).toBe('daemon');
    expect(fs.readFileSync(runtime.wasmPath, 'utf8')).toBe('wasm');
  });
});
