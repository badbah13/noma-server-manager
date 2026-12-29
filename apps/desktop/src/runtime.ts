import fs from 'node:fs';
import path from 'node:path';
import { daemonRuntimeDir } from '@noma/shared';

/** Electron support files that are required when the copied executable runs as Node. */
const RUNTIME_SUPPORT_FILES = ['icudtl.dat', 'v8_context_snapshot.bin', 'snapshot_blob.bin'] as const;

export interface DaemonRuntimeOptions {
  localAppData: string;
  version: string;
  /** The installed Electron executable. */
  exePath: string;
  /** Source daemon bundle (may be inside app.asar). */
  daemonEntry: string;
  /** Source SQL wasm file (may be inside app.asar). */
  wasmPath: string;
}

export interface DaemonRuntimeCommand {
  dir: string;
  command: string;
  args: string[];
  wasmPath: string;
  entryPath: string;
}

function syncRuntimeFile(source: string, dest: string): void {
  const data = fs.readFileSync(source);
  try {
    if (fs.existsSync(dest) && fs.readFileSync(dest).equals(data)) return;
  } catch {
    // Rewrite below.
  }
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, dest);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    // A running daemon can keep an old bundle file open. The existing file is still usable.
    if (!fs.existsSync(dest)) throw e;
  }
}

/**
 * Copies the background service runtime (Electron exe, daemon bundle, SQL wasm) to a local
 * folder outside the program folder. The Windows installer only stops processes that run from
 * the program folder, so a running service and its Minecraft servers survive a repair.
 */
export function prepareDaemonRuntime(opts: DaemonRuntimeOptions): DaemonRuntimeCommand {
  const dir = daemonRuntimeDir(opts.localAppData, opts.version);
  fs.mkdirSync(dir, { recursive: true });
  const command = path.join(dir, 'NomaRuntime.exe');
  const entryPath = path.join(dir, 'daemon.cjs');
  const wasmPath = path.join(dir, 'sql-wasm.wasm');
  if (!fs.existsSync(command)) {
    const tmp = `${command}.${process.pid}.tmp`;
    try {
      fs.copyFileSync(opts.exePath, tmp);
      fs.renameSync(tmp, command);
    } catch (e) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // ignore
      }
      throw e;
    }
  }
  // A copied Electron executable still needs its ICU data and V8 snapshots next to it.
  const installDir = path.dirname(opts.exePath);
  for (const name of RUNTIME_SUPPORT_FILES) {
    const source = path.join(installDir, name);
    if (!fs.existsSync(source)) {
      throw new Error(`The Noma service runtime file is missing: ${name}`);
    }
    syncRuntimeFile(source, path.join(dir, name));
  }
  syncRuntimeFile(opts.daemonEntry, entryPath);
  syncRuntimeFile(opts.wasmPath, wasmPath);
  return { dir, command, args: [entryPath], wasmPath, entryPath };
}
