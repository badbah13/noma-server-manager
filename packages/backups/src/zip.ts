import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import yauzl from 'yauzl';
import { NomaError, generateId, isPathInside } from '@noma/shared';

export interface CreateZipOptions {
  /** Return true to skip a relative path (forward slashes). */
  exclude?: (relativePath: string, isDirectory: boolean) => boolean;
  onEntry?: (relativePath: string) => void;
}

export interface CreateZipResult {
  filePath: string;
  entries: number;
  sizeBytes: number;
}

async function collectFiles(
  root: string,
  current: string,
  exclude: CreateZipOptions['exclude'],
  out: Array<{ full: string; rel: string }>,
): Promise<void> {
  const entries = await fs.readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(current, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (entry.isSymbolicLink()) continue; // Never follow or archive symlinks.
    if (entry.isDirectory()) {
      if (exclude?.(rel, true)) continue;
      await collectFiles(root, full, exclude, out);
    } else if (entry.isFile()) {
      if (exclude?.(rel, false)) continue;
      out.push({ full, rel });
    }
  }
}

/** Creates a zip archive from a folder. The archive is written to a temp file and renamed at the end. */
export async function createZipFromDirectory(sourceDir: string, zipPath: string, options: CreateZipOptions = {}): Promise<CreateZipResult> {
  const root = path.resolve(sourceDir);
  const files: Array<{ full: string; rel: string }> = [];
  await collectFiles(root, root, options.exclude, files);
  await fs.mkdir(path.dirname(zipPath), { recursive: true });
  const tmpPath = `${zipPath}.part-${generateId()}`;
  const zip = new yazl.ZipFile();
  let entries = 0;
  for (const f of files) {
    let st;
    try {
      st = await fs.stat(f.full);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    zip.addFile(f.full, f.rel, { mtime: st.mtime, mode: st.mode });
    entries++;
    options.onEntry?.(f.rel);
  }
  // Always keep an (empty) marker so the archive is a valid, identifiable server backup.
  zip.addBuffer(Buffer.from(JSON.stringify({ createdBy: 'Noma Server Manager', createdAt: new Date().toISOString() }), 'utf8'), '.noma-backup.json');
  const output = createWriteStream(tmpPath);
  zip.outputStream.pipe(output);
  try {
    await new Promise<void>((resolve, reject) => {
      output.on('close', () => resolve());
      output.on('error', reject);
      zip.outputStream.on('error', reject);
      zip.end();
    });
    const st = await fs.stat(tmpPath);
    await fs.rename(tmpPath, zipPath);
    return { filePath: zipPath, entries, sizeBytes: st.size };
  } catch (e) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw new NomaError('BACKUP_FAILED', 'The backup archive could not be created.', {
      hint: 'Check that there is enough free disk space and that the server folder is readable.',
      details: e instanceof Error ? e.message : String(e),
    });
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Incremental CRC-32 (used to verify archive integrity; yauzl itself does not check CRCs). */
class Crc32 {
  private crc = 0xffffffff;
  update(buf: Buffer): this {
    let c = this.crc;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    this.crc = c;
    return this;
  }
  digest(): number {
    return (this.crc ^ 0xffffffff) >>> 0;
  }
}

export interface VerifyZipResult {
  ok: boolean;
  entries: number;
  totalUncompressedBytes: number;
  error: string | null;
}

function isSafeArchivePath(name: string): boolean {
  if (!name || name.includes('\0')) return false;
  const normalized = name.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  for (const seg of normalized.split('/')) {
    if (seg === '..') return false;
  }
  return true;
}

/** Fully reads the archive to validate the central directory, every path and every CRC. */
export async function verifyZipFile(zipPath: string): Promise<VerifyZipResult> {
  return new Promise((resolve) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) {
        resolve({ ok: false, entries: 0, totalUncompressedBytes: 0, error: err?.message ?? 'The archive could not be opened.' });
        return;
      }
      let entries = 0;
      let total = 0;
      let settled = false;
      const finish = (result: VerifyZipResult) => {
        if (settled) return;
        settled = true;
        try {
          zip.close();
        } catch {
          // ignore
        }
        resolve(result);
      };
      zip.on('error', (e) => finish({ ok: false, entries, totalUncompressedBytes: total, error: e.message }));
      zip.on('end', () => finish({ ok: true, entries, totalUncompressedBytes: total, error: null }));
      zip.on('entry', (entry: yauzl.Entry) => {
        entries++;
        total += entry.uncompressedSize;
        if (!isSafeArchivePath(entry.fileName)) {
          finish({ ok: false, entries, totalUncompressedBytes: total, error: `Unsafe path in archive: ${entry.fileName}` });
          return;
        }
        if (entry.fileName.endsWith('/')) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            finish({ ok: false, entries, totalUncompressedBytes: total, error: streamErr?.message ?? 'Could not read an archive entry.' });
            return;
          }
          const crc = new Crc32();
          stream.on('data', (chunk: Buffer) => crc.update(chunk));
          stream.on('error', (e) => finish({ ok: false, entries, totalUncompressedBytes: total, error: e.message }));
          stream.on('end', () => {
            if (settled) return;
            if (crc.digest() !== entry.crc32) {
              finish({ ok: false, entries, totalUncompressedBytes: total, error: `CRC mismatch in archive entry: ${entry.fileName}` });
              return;
            }
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

export interface ExtractZipOptions {
  maxTotalBytes?: number;
  maxEntries?: number;
  onProgress?: (extractedEntries: number) => void;
}

function isSymlinkEntry(entry: yauzl.Entry): boolean {
  const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
  return mode === 0xa000;
}

/** Safely extracts an archive into an empty destination directory. Rejects traversal and symlinks. */
export async function extractZipToDirectory(zipPath: string, destDir: string, options: ExtractZipOptions = {}): Promise<{ entries: number; totalBytes: number }> {
  const { maxTotalBytes = 60 * 1024 * 1024 * 1024, maxEntries = 200_000, onProgress } = options;
  const root = path.resolve(destDir);
  await fs.mkdir(root, { recursive: true });
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) {
        reject(new NomaError('ARCHIVE_INVALID', 'The backup archive could not be opened.', { details: err?.message ?? null }));
        return;
      }
      let entries = 0;
      let total = 0;
      let settled = false;
      const fail = (e: unknown) => {
        if (settled) return;
        settled = true;
        try {
          zip.close();
        } catch {
          // ignore
        }
        reject(e instanceof NomaError ? e : new NomaError('ARCHIVE_INVALID', 'The backup archive is damaged.', { details: e instanceof Error ? e.message : String(e) }));
      };
      zip.on('error', (e) => fail(e));
      zip.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ entries, totalBytes: total });
      });
      zip.on('entry', (entry: yauzl.Entry) => {
        if (settled) return;
        entries++;
        if (entries > maxEntries) {
          fail(new NomaError('ARCHIVE_INVALID', 'The archive contains too many files.'));
          return;
        }
        if (!isSafeArchivePath(entry.fileName)) {
          fail(new NomaError('ARCHIVE_INVALID', 'The archive contains an unsafe path.', { details: entry.fileName }));
          return;
        }
        if (isSymlinkEntry(entry)) {
          fail(new NomaError('ARCHIVE_INVALID', 'The archive contains a symbolic link, which is not allowed in backups.'));
          return;
        }
        total += entry.uncompressedSize;
        if (total > maxTotalBytes) {
          fail(new NomaError('ARCHIVE_INVALID', 'The archive is larger than the allowed size.'));
          return;
        }
        const target = path.resolve(root, entry.fileName.replace(/\\/g, '/'));
        if (!isPathInside(root, target) || target === root) {
          fail(new NomaError('ARCHIVE_INVALID', 'The archive contains an unsafe path.', { details: entry.fileName }));
          return;
        }
        if (entry.fileName.endsWith('/')) {
          fs.mkdir(target, { recursive: true }).then(() => {
            if (!settled) zip.readEntry();
          }, fail);
          return;
        }
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            fail(streamErr ?? new Error('Could not read an archive entry.'));
            return;
          }
          const crc = new Crc32();
          const crcTap = new Transform({
            transform(chunk: Buffer, _enc, callback) {
              crc.update(chunk);
              callback(null, chunk);
            },
          });
          fs.mkdir(path.dirname(target), { recursive: true })
            .then(() => pipeline(stream, crcTap, createWriteStream(target)))
            .then(async () => {
              if (settled) return;
              if (crc.digest() !== entry.crc32) {
                await fs.rm(target, { force: true }).catch(() => undefined);
                fail(new NomaError('ARCHIVE_INVALID', 'An entry in the archive is damaged (CRC mismatch).', { details: entry.fileName }));
                return;
              }
              onProgress?.(entries);
              zip.readEntry();
            }, fail);
        });
      });
      zip.readEntry();
    });
  });
}
