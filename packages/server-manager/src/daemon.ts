import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync, { createWriteStream } from 'node:fs';
import path from 'node:path';
import { errorMessage, generateId, NomaError } from '@noma/shared';
import { ServerManager, type ServerManagerOptions } from './server-manager';
import { startApiServer, type ApiServerHandle } from './api/server';
import { startRemoteServer, type RemoteServerHandle } from './remote-server';
import { REMOTE_API_PORT } from './remote-access';
import { getAppPaths, resolveDataDir } from './paths';
import { DAEMON_API_REVISION } from './daemon-version';

export interface DaemonInfo {
  pid: number;
  port: number;
  token: string;
  url: string;
  startedAt: string;
  version: string;
  dataDir: string;
  agent?: boolean;
}

/** True when the daemon info read from disk points at a different daemon than the one the app is using. */
export function daemonChanged(current: DaemonInfo | null, next: DaemonInfo | null): boolean {
  if (!next) return false;
  if (!current) return true;
  return current.url !== next.url || current.token !== next.token || current.pid !== next.pid;
}

export function daemonInfoPath(dataDir: string = resolveDataDir()): string {
  return getAppPaths(dataDir).daemonInfoFile;
}

export function readDaemonInfo(dataDir: string = resolveDataDir()): DaemonInfo | null {
  try {
    // Synchronous read is fine for this tiny file and keeps startup simple.
    const raw = fsSync.readFileSync(daemonInfoPath(dataDir), 'utf8');
    const parsed = JSON.parse(raw) as Partial<DaemonInfo>;
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.port === 'number' &&
      typeof parsed.token === 'string' &&
      parsed.token.length >= 16 &&
      typeof parsed.url === 'string' &&
      (parsed.url.startsWith('http://') || parsed.url.startsWith('https://'))
    ) {
      return {
        pid: parsed.pid,
        port: parsed.port,
        token: parsed.token,
        url: parsed.url,
        startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
        version: typeof parsed.version === 'string' ? parsed.version : '0.0.0',
        dataDir: typeof parsed.dataDir === 'string' ? parsed.dataDir : dataDir,
        agent: parsed.agent === true,
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function writeDaemonInfo(dataDir: string, info: DaemonInfo): Promise<void> {
  const file = daemonInfoPath(dataDir);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(info, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, file);
  try {
    await fs.chmod(file, 0o600);
  } catch {
    // Windows: the file lives in the user's profile folder already.
  }
}

async function removeDaemonInfoIfMatches(dataDir: string, token: string): Promise<void> {
  const current = readDaemonInfo(dataDir);
  if (current && current.token === token) {
    await fs.rm(daemonInfoPath(dataDir), { force: true }).catch(() => undefined);
  }
}

/**
 * Checks a daemon by calling /api/health with its token.
 *   ok    = alive and compatible with this app build
 *   stale = alive Noma daemon from an older build (different API revision)
 *   dead  = did not answer or not a Noma daemon
 */
async function probeDaemon(info: DaemonInfo, timeoutMs = 1500): Promise<'ok' | 'stale' | 'dead'> {
  try {
    const res = await fetch(`${info.url}/api/health`, {
      headers: { Authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return 'dead';
    const body = (await res.json()) as { ok?: boolean; service?: string; apiRevision?: unknown };
    if (body.ok !== true || body.service !== 'noma-server-manager') return 'dead';
    return body.apiRevision === DAEMON_API_REVISION ? 'ok' : 'stale';
  } catch {
    return 'dead';
  }
}

/** Checks that a daemon is alive and compatible by calling /api/health with its token. */
export async function pingDaemon(info: DaemonInfo, timeoutMs = 1500): Promise<boolean> {
  return (await probeDaemon(info, timeoutMs)) === 'ok';
}

export interface RunDaemonOptions {
  dataDir?: string;
  host?: string;
  port?: number;
  token?: string;
  wasmPath?: string;
  appVersion?: string;
  writeDaemonInfo?: boolean;
  isAgent?: boolean;
  tls?: { cert: string; key: string };
  managerOptions?: Partial<ServerManagerOptions>;
  onReady?: (info: DaemonInfo) => void;
  /** Do not install process signal handlers (used when embedding in Electron tests). */
  noSignals?: boolean;
}

export interface RunningDaemon {
  info: DaemonInfo;
  manager: ServerManager;
  api: ApiServerHandle;
  close: () => Promise<void>;
}

/** Starts the manager + API server in this process (used by the daemon command and the remote agent). */
export async function runDaemon(options: RunDaemonOptions = {}): Promise<RunningDaemon> {
  const dataDir = path.resolve(options.dataDir ?? process.env.NOMA_DATA_DIR ?? resolveDataDir());
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const token = options.token ?? randomBytes(32).toString('hex');
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(token)) {
    throw new NomaError('INVALID_INPUT', 'The API token must be 16 to 200 characters and use only letters, numbers, "_" and "-".', {
      hint: 'Generate a long random token, for example with: noma agent token',
    });
  }
  if (options.isAgent && !options.token) {
    throw errTokenRequired();
  }
  const manager = await ServerManager.create({
    dataDir,
    wasmPath: options.wasmPath,
    appVersion: options.appVersion,
    ...options.managerOptions,
  });
  let closing: Promise<void> | null = null;
  let api: ApiServerHandle;
  let remote: RemoteServerHandle | null = null;
  const close = async (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      try {
        if (remote) await remote.close();
      } catch {
        // ignore
      }
      try {
        await api.close();
      } catch {
        // ignore
      }
      await manager.shutdown();
      if (options.writeDaemonInfo) await removeDaemonInfoIfMatches(dataDir, token);
    })();
    return closing;
  };
  try {
    api = await startApiServer(manager, {
      host,
      port,
      token,
      tls: options.tls,
      onShutdown: () => {
        void close().then(() => {
          if (!options.noSignals) process.exit(0);
        });
      },
    });
  } catch (e) {
    await manager.shutdown().catch(() => undefined);
    throw e;
  }
  // LAN remote API for the phone app. It is separate from the loopback API: no bearer token,
  // passcode-checked, and only reachable to devices on the same network.
  if (!options.isAgent) {
    try {
      remote = await startRemoteServer(manager, {
        host: '0.0.0.0',
        port: manager.getSettings().remotePort || REMOTE_API_PORT,
      });
    } catch (e) {
      manager.logger.warn('remote', `Remote API did not start on port ${manager.getSettings().remotePort || REMOTE_API_PORT}: ${errorMessage(e)}`);
    }
  }
  const urlHost = host.includes(':') ? `[${host}]` : host;
  const scheme = options.tls ? 'https' : 'http';
  const info: DaemonInfo = {
    pid: process.pid,
    port: api.port,
    token,
    url: `${scheme}://${urlHost}:${api.port}`,
    startedAt: new Date().toISOString(),
    version: options.appVersion ?? '1.0.1',
    dataDir,
    agent: options.isAgent === true,
  };
  if (options.writeDaemonInfo) {
    await writeDaemonInfo(dataDir, info);
  }
  if (!options.noSignals) {
    const shutdown = () => {
      void close().finally(() => process.exit(0));
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    process.once('SIGHUP', shutdown);
  }
  options.onReady?.(info);
  return { info, manager, api, close };
}

function errTokenRequired(): NomaError {
  return new NomaError('INVALID_INPUT', 'Agent mode needs a token.', {
    hint: 'Start the agent with --token <long-random-token> or set NOMA_AGENT_TOKEN.',
  });
}

export interface EnsureDaemonOptions {
  dataDir?: string;
  /** How to start the daemon process. */
  spawn: { command: string; args: string[]; env?: Record<string, string> };
  wasmPath?: string;
  timeoutMs?: number;
  detached?: boolean;
}

export interface EnsureDaemonResult {
  info: DaemonInfo;
  spawned: boolean;
  child: ChildProcess | null;
}

/**
 * Makes sure a local daemon is running for `dataDir`. If a healthy daemon is already registered in
 * daemon.json it is reused; otherwise a new one is spawned and awaited.
 */
export async function ensureDaemon(options: EnsureDaemonOptions): Promise<EnsureDaemonResult> {
  const dataDir = path.resolve(options.dataDir ?? process.env.NOMA_DATA_DIR ?? resolveDataDir());
  const existing = readDaemonInfo(dataDir);
  if (existing) {
    const state = await probeDaemon(existing);
    if (state === 'ok') {
      return { info: existing, spawned: false, child: null };
    }
    if (state === 'stale') {
      // A Noma daemon from an older build is still running. Its API does not match this app, so
      // stop it before a new daemon starts (otherwise old responses reach the new interface).
      for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        try {
          process.kill(existing.pid, signal);
        } catch {
          // Already gone or not allowed to terminate: the spawn below still runs.
        }
        await sleep(500);
        if ((await probeDaemon(existing, 500)) === 'dead') break;
      }
    }
    await fs.rm(daemonInfoPath(dataDir), { force: true }).catch(() => undefined);
  }
  const env: Record<string, string> = {
    ...process.env as Record<string, string>,
    ...options.spawn.env,
    NOMA_DATA_DIR: dataDir,
  };
  if (options.wasmPath) env.NOMA_SQL_WASM = options.wasmPath;
  let child: ChildProcess;
  try {
    child = spawn(options.spawn.command, options.spawn.args, {
      detached: options.detached !== false,
      stdio: 'ignore',
      windowsHide: true,
      env,
      shell: false,
    });
  } catch (e) {
    throw new NomaError('DAEMON_FAILED', 'The local Noma service could not be started.', { details: errorMessage(e) });
  }
  let spawnError: string | null = null;
  child.once('error', (e) => {
    spawnError = e.message;
  });
  child.unref();
  const timeoutMs = options.timeoutMs ?? 20_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnError) {
      throw new NomaError('DAEMON_FAILED', 'The local Noma service could not be started.', { details: spawnError });
    }
    const info = readDaemonInfo(dataDir);
    if (info && (await pingDaemon(info, 800))) {
      return { info, spawned: true, child };
    }
    await sleep(200);
  }
  throw new NomaError('DAEMON_FAILED', 'The local Noma service did not start in time.', {
    hint: 'Run "noma daemon run" in a terminal to see the error message.',
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { generateId, createWriteStream };
