import fs from 'node:fs/promises';
import path from 'node:path';
import { NomaError, generateId, isPathInside, type ServerType } from '@noma/shared';
import { createZipFromDirectory, extractZipToDirectory, verifyZipFile } from './zip';
import { hashFile } from '@noma/minecraft';

export interface BackupExclusions {
  /** Absolute paths that must never be included (for example the backup folder). */
  excludeAbsolutePaths?: string[];
  /** Extra relative paths to exclude. */
  excludeRelative?: string[];
}

/** Default rule for what is left out of a server backup. Worlds, configs, mods/plugins and jars are included. */
export function shouldExcludeFromBackup(relativePath: string, isDirectory: boolean): boolean {
  const p = relativePath.replace(/\\/g, '/');
  const lower = p.toLowerCase();
  if (lower === 'logs' || lower.startsWith('logs/')) return true;
  if (lower === 'cache' || lower.startsWith('cache/')) return true;
  if (lower === '.noma' || lower.startsWith('.noma/')) return true;
  if (lower === '.fabric' || lower.startsWith('.fabric/remappedJars/')) return isDirectory && lower === '.fabric/remappedJars';
  if (isDirectory && /(^|\/)(tmp|temp)$/.test(lower)) return true;
  if (/(^|\/)session\.lock$/.test(lower)) return true;
  if (/\.(part|tmp|lock)$/.test(lower)) return true;
  if (/(^|\/)backups?$/.test(lower)) return true;
  return false;
}

export interface CreateBackupOptions {
  serverDir: string;
  backupDir: string;
  name: string;
  exclusions?: BackupExclusions;
  onProgress?: (message: string) => void;
}

export interface CreatedBackupArchive {
  id: string;
  name: string;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  sha256: string;
  entries: number;
  createdAt: string;
}

export function buildBackupFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `backup-${stamp}-${generateId().slice(0, 4)}`;
}

/** Ensures the backup folder is not inside the server folder (a restore replaces the server folder). */
export function assertBackupDirOutsideServer(serverDir: string, backupDir: string): void {
  if (isPathInside(serverDir, backupDir)) {
    throw new NomaError('INVALID_INPUT', 'The backup folder must be outside the server folder.', {
      hint: 'If backups were stored inside the server folder, restoring a backup would delete them. Choose another folder.',
    });
  }
}

/**
 * Creates a verified zip backup of a server folder.
 * Returns the archive metadata; the caller stores it in the database.
 */
export async function createBackupArchive(opts: CreateBackupOptions): Promise<CreatedBackupArchive> {
  const serverDir = path.resolve(opts.serverDir);
  const backupDir = path.resolve(opts.backupDir);
  assertBackupDirOutsideServer(serverDir, backupDir);
  const created = await fs.stat(serverDir).catch(() => null);
  if (!created?.isDirectory()) {
    throw new NomaError('NOT_FOUND', 'The server folder was not found.', { hint: `Folder: ${serverDir}` });
  }
  await fs.mkdir(backupDir, { recursive: true });
  const baseName = buildBackupFileName();
  const fileName = `${baseName}.zip`;
  const filePath = path.join(backupDir, fileName);
  const excludeAbs = (opts.exclusions?.excludeAbsolutePaths ?? []).map((p) => path.resolve(p));
  const excludeRel = new Set((opts.exclusions?.excludeRelative ?? []).map((p) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')));
  opts.onProgress?.('Writing server files to the archive...');
  const zip = await createZipFromDirectory(serverDir, filePath, {
    exclude: (rel, isDir) => {
      if (shouldExcludeFromBackup(rel, isDir)) return true;
      if (excludeRel.has(rel) || Array.from(excludeRel).some((r) => rel.startsWith(`${r}/`))) return true;
      const abs = path.resolve(serverDir, rel);
      if (excludeAbs.some((ex) => abs === ex || isPathInside(ex, abs))) return true;
      return false;
    },
  });
  opts.onProgress?.('Verifying the backup archive...');
  const verified = await verifyZipFile(filePath);
  if (!verified.ok) {
    await fs.rm(filePath, { force: true }).catch(() => undefined);
    throw new NomaError('ARCHIVE_INVALID', 'The new backup archive did not pass verification and was removed.', {
      hint: 'Try again. If this keeps happening, check the disk for errors.',
      details: verified.error,
    });
  }
  const sha256 = await hashFile(filePath, 'sha256');
  const st = await fs.stat(filePath);
  return {
    id: generateId('bk_'),
    name: opts.name,
    fileName,
    filePath,
    sizeBytes: st.size,
    sha256,
    entries: verified.entries,
    createdAt: new Date().toISOString(),
  };
}

export interface RestoreBackupOptions {
  backupFilePath: string;
  serverDir: string;
  /** Called after extraction, before the folder swap. Throw to abort the restore. */
  validate?: (stagingDir: string) => Promise<void>;
  onProgress?: (message: string) => void;
}

export interface RestoreBackupResult {
  restoredAt: string;
  entries: number;
}

/**
 * Restores an archive into `serverDir`. The archive is verified and extracted to a staging folder
 * first; the current folder is only replaced after a successful extraction. The old folder is kept
 * until the swap succeeds so a failure leaves the server untouched.
 * The server MUST be stopped by the caller. Callers must also create a safety backup first.
 */
export async function restoreBackupArchive(opts: RestoreBackupOptions): Promise<RestoreBackupResult> {
  const serverDir = path.resolve(opts.serverDir);
  const parent = path.dirname(serverDir);
  const base = path.basename(serverDir);
  const backupFilePath = path.resolve(opts.backupFilePath);
  const st = await fs.stat(backupFilePath).catch(() => null);
  if (!st?.isFile()) throw new NomaError('NOT_FOUND', 'The backup file was not found.', { hint: `File: ${backupFilePath}` });
  opts.onProgress?.('Verifying the backup archive...');
  const verified = await verifyZipFile(backupFilePath);
  if (!verified.ok) {
    throw new NomaError('ARCHIVE_INVALID', 'The backup archive is damaged and cannot be restored.', {
      hint: 'Choose another backup.',
      details: verified.error,
    });
  }
  const staging = path.join(parent, `.${base}.restore-${generateId()}`);
  const oldDir = path.join(parent, `.${base}.old-${generateId()}`);
  await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  await fs.mkdir(staging, { recursive: true });
  try {
    opts.onProgress?.('Extracting the backup...');
    const extracted = await extractZipToDirectory(backupFilePath, staging);
    await opts.validate?.(staging);
    opts.onProgress?.('Replacing the server files...');
    const serverExists = await fs.stat(serverDir).then((s) => s.isDirectory(), () => false);
    if (serverExists) {
      await fs.rename(serverDir, oldDir);
    }
    try {
      await fs.rename(staging, serverDir);
    } catch (swapError) {
      if (serverExists) {
        await fs.rename(oldDir, serverDir).catch(() => undefined);
      }
      throw swapError;
    }
    if (serverExists) {
      await fs.rm(oldDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    }
    return { restoredAt: new Date().toISOString(), entries: extracted.entries };
  } catch (e) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    if (e instanceof NomaError) throw e;
    throw new NomaError('RESTORE_FAILED', 'The backup could not be restored. The server files were not changed.', {
      hint: 'Make sure the server is stopped and no other program is using files in the server folder.',
      details: e instanceof Error ? e.message : String(e),
    });
  }
}

export interface BackupMeta {
  id: string;
  createdAt: string;
}

/** Returns the backups to delete so that at most `maxBackups` newest backups remain. */
export function selectBackupsToPrune<T extends BackupMeta>(backups: T[], maxBackups: number): T[] {
  const keep = Math.max(1, Math.floor(maxBackups));
  const sorted = backups.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return sorted.slice(keep);
}

export interface BackupArchiveInfo {
  mcVersion: string | null;
  serverType: ServerType | null;
}

/** Reads basic info from a backup listing for display. */
export function backupDisplaySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
