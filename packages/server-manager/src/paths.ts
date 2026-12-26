import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export interface AppPaths {
  dataDir: string;
  dbFile: string;
  serversDir: string;
  backupsDir: string;
  runtimesDir: string;
  cacheDir: string;
  logsDir: string;
  appLogsDir: string;
  serverLogsDir: string;
  crashesDir: string;
  secretsKeyFile: string;
  daemonInfoFile: string;
}

/** Resolves the user data folder (overridable with NOMA_DATA_DIR for tests and portable installs). */
export function resolveDataDir(): string {
  if (process.env.NOMA_DATA_DIR && process.env.NOMA_DATA_DIR.trim() !== '') {
    return path.resolve(process.env.NOMA_DATA_DIR);
  }
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'NomaServerManager');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'NomaServerManager');
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(xdg, 'noma-server-manager');
}

export function getAppPaths(dataDir: string = resolveDataDir()): AppPaths {
  const root = path.resolve(dataDir);
  return {
    dataDir: root,
    dbFile: path.join(root, 'noma.db'),
    serversDir: path.join(root, 'servers'),
    backupsDir: path.join(root, 'backups'),
    runtimesDir: path.join(root, 'runtimes'),
    cacheDir: path.join(root, 'cache'),
    logsDir: path.join(root, 'logs'),
    appLogsDir: path.join(root, 'logs', 'application'),
    serverLogsDir: path.join(root, 'logs', 'servers'),
    crashesDir: path.join(root, 'logs', 'crashes'),
    secretsKeyFile: path.join(root, 'secrets.key'),
    daemonInfoFile: path.join(root, 'daemon.json'),
  };
}

export async function ensureAppDirs(paths: AppPaths): Promise<void> {
  const dirs = [
    paths.dataDir,
    paths.serversDir,
    paths.backupsDir,
    paths.runtimesDir,
    paths.cacheDir,
    paths.appLogsDir,
    paths.serverLogsDir,
    paths.crashesDir,
  ];
  for (const dir of dirs) {
    await fs.mkdir(dir, { recursive: true });
  }
}

/** Creates a safe folder name from a server name. */
export function slugifyServerName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'server';
}

/** Computes the largest memory allocation that is reasonably safe on this machine. */
export function safeMaxMemoryMb(totalMemoryMb: number = Math.floor(os.totalmem() / 1024 / 1024)): number {
  const seventyFive = Math.floor((totalMemoryMb * 0.75) / 256) * 256;
  return Math.max(512, Math.min(seventyFive, totalMemoryMb - 768));
}
