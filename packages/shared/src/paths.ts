import path from 'node:path';
import fs from 'node:fs/promises';
import { NomaError, err } from './errors';

const WINDOWS_RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

export function isReservedWindowsName(segment: string): boolean {
  const base = segment.split('.')[0]?.trim().toUpperCase() ?? '';
  return WINDOWS_RESERVED.has(base);
}

/** True when `candidate` equals `root` or is below it. Both paths are resolved first. */
export function isPathInside(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Checks a single file or folder name (no separators, no traversal, no reserved device names). */
export function validateFileName(name: string): string {
  if (typeof name !== 'string' || name.length === 0 || name.length > 255) {
    throw err.invalid('The name must be between 1 and 255 characters.');
  }
  if (name === '.' || name === '..') throw err.invalid('That name is not allowed.');
  if (/[\\/:*?"<>|\0]/.test(name)) throw err.invalid('The name contains characters that are not allowed.');
  if (/[\x00-\x1f]/.test(name)) throw err.invalid('The name contains control characters.');
  if (/[. ]$/.test(name)) throw err.invalid('The name must not end with a dot or a space.');
  if (isReservedWindowsName(name)) throw err.invalid('That name is reserved by Windows.');
  return name;
}

/**
 * Resolves a user supplied relative path inside `root`.
 * Rejects absolute paths, drive letters, NUL bytes, stream names and any `..` segment.
 */
export function safeResolve(root: string, userPath: string): string {
  if (typeof userPath !== 'string') throw err.pathTraversal();
  if (userPath.includes('\0')) throw err.pathTraversal('That path contains invalid characters.');
  const normalized = userPath.replace(/\\/g, '/').trim();
  if (normalized === '' || normalized === '.') return path.resolve(root);
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || path.isAbsolute(userPath)) {
    throw err.pathTraversal('Absolute paths are not allowed.');
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw err.pathTraversal();
    if (seg.includes(':')) throw err.pathTraversal('That path contains invalid characters.');
    if (/[\x00-\x1f]/.test(seg)) throw err.pathTraversal('That path contains invalid characters.');
    if (isReservedWindowsName(seg)) throw err.pathTraversal('That path uses a reserved Windows name.');
  }
  const resolved = path.resolve(root, normalized);
  if (!isPathInside(root, resolved)) throw err.pathTraversal();
  return resolved;
}

/**
 * Like safeResolve, but also resolves symlinks for existing paths and verifies the real target
 * stays inside the real root. Use this before reading or writing through the file manager.
 */
export async function safeResolveReal(root: string, userPath: string): Promise<string> {
  const resolved = safeResolve(root, userPath);
  const realRoot = await fs.realpath(path.resolve(root));
  // Find the deepest existing ancestor and verify its real path is inside the real root.
  let probe = resolved;
  for (;;) {
    try {
      const real = await fs.realpath(probe);
      if (!isPathInside(realRoot, real)) throw err.pathTraversal();
      break;
    } catch (e) {
      if (e instanceof NomaError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        if (code === 'EACCES' || code === 'EPERM') throw err.forbidden('Access to that path was denied.');
        throw e;
      }
      const parent = path.dirname(probe);
      if (parent === probe) throw err.pathTraversal();
      probe = parent;
    }
  }
  return resolved;
}

/** Converts an absolute path inside root to a forward-slash relative path. */
export function relativePathInside(root: string, absolute: string): string {
  if (!isPathInside(root, absolute)) throw err.pathTraversal();
  const rel = path.relative(path.resolve(root), path.resolve(absolute));
  return rel.split(path.sep).join('/');
}

/** File name proposed by a client for uploads. Only takes the base name and validates it. */
export function sanitizeUploadName(name: string): string {
  const base = path.basename(name.replace(/\\/g, '/'));
  return validateFileName(base);
}

export function isLikelyTextFile(fileName: string, sample?: Buffer): boolean {
  if (sample && sample.includes(0)) return false;
  const ext = path.extname(fileName).toLowerCase();
  const binary = new Set([
    '.jar', '.zip', '.gz', '.tar', '.tgz', '.7z', '.rar', '.class', '.png', '.jpg', '.jpeg', '.gif',
    '.webp', '.ico', '.pdf', '.exe', '.dll', '.so', '.dylib', '.bin', '.dat', '.dat_old', '.mca',
    '.mcr', '.db', '.sqlite', '.wasm', '.mp3', '.ogg', '.wav', '.mp4', '.woff', '.woff2', '.ttf',
  ]);
  return !binary.has(ext);
}
