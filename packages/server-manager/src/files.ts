import fs from 'node:fs/promises';
import path from 'node:path';
import {
  NomaError,
  err,
  generateId,
  isLikelyTextFile,
  isPathInside,
  relativePathInside,
  safeResolveReal,
  validateFileName,
  type DirectoryListing,
  type FileContent,
  type FileEntry,
  type ServerRecord,
  type WorldInfo,
} from '@noma/shared';
import { getDiskSpace, getDirectorySize } from './metrics';
import { extractZipToDirectory, verifyZipFile } from '@noma/backups';
import { isEulaAcceptedText, parsePropertiesText, setPropertiesText } from '@noma/minecraft';

const MAX_EDITABLE_BYTES = 1_000_000;
const MAX_WRITE_BYTES = 2_000_000;
const MAX_DIRECTORY_ENTRIES = 5000;

function normalizeRel(rel: string): string {
  if (typeof rel !== 'string') throw err.invalid('The path is not valid.');
  const raw = rel.replace(/\\/g, '/');
  if (raw.includes('\0')) throw err.pathTraversal('That path contains invalid characters.');
  const norm = raw.trim().replace(/\/+$/, '');
  if (norm === '' || norm === '.') return '';
  // Absolute paths and drive letters are never accepted, not even as a "relative" path inside the folder.
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) {
    throw err.pathTraversal('Use a path relative to the server folder.');
  }
  return norm;
}

function topSegment(rel: string): string {
  return normalizeRel(rel).split('/')[0] ?? '';
}

/** Files inside `.noma` are managed by Noma and must not be changed through the file manager. */
export function assertNotReserved(rel: string): void {
  if (topSegment(rel) === '.noma') {
    throw new NomaError('FORBIDDEN_PATH', 'The .noma folder is managed by Noma and cannot be changed in the file manager.', {
      hint: 'Use the server settings pages for installations and configuration.',
    });
  }
}

export async function listDirectory(serverDir: string, relPath: string): Promise<DirectoryListing> {
  const rel = normalizeRel(relPath);
  const resolved = await safeResolveReal(serverDir, rel);
  let st;
  try {
    st = await fs.stat(resolved);
  } catch {
    throw err.notFound('That folder');
  }
  if (!st.isDirectory()) throw err.invalid('That path is not a folder.');
  const entries = await fs.readdir(resolved, { withFileTypes: true });
  const out: FileEntry[] = [];
  for (const entry of entries) {
    if (out.length >= MAX_DIRECTORY_ENTRIES) break;
    const full = path.join(resolved, entry.name);
    let sizeBytes: number | null = null;
    let modifiedAt: string | null = null;
    let isDirectory = entry.isDirectory();
    try {
      const s = await fs.lstat(full);
      if (s.isSymbolicLink()) {
        // Do not follow symlinks in listings; show them as files with unknown size.
        isDirectory = false;
      } else if (s.isDirectory()) {
        isDirectory = true;
      } else {
        sizeBytes = s.size;
      }
      modifiedAt = s.mtime.toISOString();
    } catch {
      // Entry vanished while listing.
    }
    out.push({
      name: entry.name,
      path: relativePathInside(path.resolve(serverDir), full),
      isDirectory,
      sizeBytes,
      modifiedAt,
    });
  }
  out.sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));
  return { path: rel, entries: out };
}

export async function readFileContent(serverDir: string, relPath: string): Promise<FileContent> {
  const rel = normalizeRel(relPath);
  if (!rel) throw err.invalid('Choose a file.');
  const resolved = await safeResolveReal(serverDir, rel);
  let st;
  try {
    st = await fs.stat(resolved);
  } catch {
    throw err.notFound('That file');
  }
  if (st.isDirectory()) throw err.invalid('That path is a folder, not a file.');
  if (st.size > MAX_EDITABLE_BYTES) {
    return { path: rel, sizeBytes: st.size, editable: false, content: null, binary: false };
  }
  const buffer = await fs.readFile(resolved);
  const sample = buffer.subarray(0, 8192);
  const binary = !isLikelyTextFile(path.basename(resolved), sample) || sample.includes(0);
  if (binary) {
    return { path: rel, sizeBytes: st.size, editable: false, content: null, binary: true };
  }
  let content = buffer.toString('utf8');
  if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);
  return { path: rel, sizeBytes: st.size, editable: true, content, binary: false };
}

async function atomicWrite(target: string, data: Buffer | string): Promise<void> {
  const dir = path.dirname(target);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.noma-tmp-${generateId()}`);
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

export async function writeFileContent(serverDir: string, relPath: string, content: string): Promise<{ sizeBytes: number }> {
  const rel = normalizeRel(relPath);
  if (!rel) throw err.invalid('Choose a file.');
  assertNotReserved(rel);
  if (typeof content !== 'string') throw err.invalid('The file content is missing.');
  if (content.includes('\0')) throw err.invalid('The file content contains binary data.');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_WRITE_BYTES) throw err.invalid('The file is too large to edit here (maximum 2 MB).');
  const resolved = await safeResolveReal(serverDir, rel);
  try {
    const st = await fs.stat(resolved);
    if (st.isDirectory()) throw err.invalid('That path is a folder, not a file.');
  } catch (e) {
    if (e instanceof NomaError) throw e;
    // New file: the parent folder must exist (or be created) inside the server folder.
  }
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  // Re-check the parent's real path after creating it, in case of symlinks.
  await safeResolveReal(serverDir, path.dirname(rel) === '.' ? '' : path.dirname(rel));
  await atomicWrite(resolved, content);
  return { sizeBytes: bytes };
}

export async function createFolder(serverDir: string, relDir: string, name: string): Promise<{ path: string }> {
  const cleanName = validateFileName(name);
  const rel = normalizeRel(relDir);
  assertNotReserved(rel);
  const parent = await safeResolveReal(serverDir, rel);
  const stat = await fs.stat(parent).catch(() => null);
  if (!stat?.isDirectory()) throw err.invalid('The parent folder does not exist.');
  const target = path.join(parent, cleanName);
  const relTarget = normalizeRel(path.posix.join(rel, cleanName));
  assertNotReserved(relTarget);
  if (await fs.stat(target).then(() => true, () => false)) {
    throw new NomaError('CONFLICT', `A file or folder named "${cleanName}" already exists.`);
  }
  await fs.mkdir(target);
  return { path: relTarget };
}

export async function renameEntry(serverDir: string, relPath: string, newName: string): Promise<{ path: string }> {
  const rel = normalizeRel(relPath);
  if (!rel) throw err.invalid('The server folder itself cannot be renamed here.');
  assertNotReserved(rel);
  const cleanName = validateFileName(newName);
  const resolved = await safeResolveReal(serverDir, rel);
  const st = await fs.stat(resolved).catch(() => null);
  if (!st) throw err.notFound('That file or folder');
  const parentRel = normalizeRel(path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel));
  const targetRel = normalizeRel(path.posix.join(parentRel, cleanName));
  assertNotReserved(targetRel);
  const target = await safeResolveReal(serverDir, targetRel);
  if (target === resolved) return { path: rel };
  if (await fs.stat(target).then(() => true, () => false)) {
    throw new NomaError('CONFLICT', `A file or folder named "${cleanName}" already exists.`);
  }
  if (process.platform === 'win32' && path.basename(resolved).toLowerCase() === cleanName.toLowerCase()) {
    // Case-only rename on Windows needs a temporary name.
    const temp = path.join(path.dirname(resolved), `.noma-rename-${generateId()}`);
    await fs.rename(resolved, temp);
    await fs.rename(temp, target);
  } else {
    await fs.rename(resolved, target);
  }
  return { path: targetRel };
}

export async function deleteEntry(serverDir: string, relPath: string): Promise<void> {
  const rel = normalizeRel(relPath);
  if (!rel) throw err.invalid('The server folder itself cannot be deleted.');
  assertNotReserved(rel);
  const resolved = await safeResolveReal(serverDir, rel);
  const st = await fs.lstat(resolved).catch(() => null);
  if (!st) throw err.notFound('That file or folder');
  if (st.isSymbolicLink()) {
    await fs.unlink(resolved);
    return;
  }
  await fs.rm(resolved, { recursive: st.isDirectory(), force: false });
}

export interface UploadTarget {
  dir: string;
  target: string;
  relPath: string;
}

/** Resolves the destination for an uploaded file. Rejects traversal, symlink escapes and .noma. */
export async function prepareUpload(serverDir: string, relDir: string, fileName: string): Promise<UploadTarget> {
  const cleanName = validateFileName(fileName);
  const rel = normalizeRel(relDir);
  const relTarget = normalizeRel(path.posix.join(rel, cleanName));
  assertNotReserved(rel);
  assertNotReserved(relTarget);
  const dir = await safeResolveReal(serverDir, rel);
  const st = await fs.stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw err.invalid('The upload folder does not exist.');
  const target = path.join(dir, cleanName);
  const existing = await fs.lstat(target).catch(() => null);
  if (existing?.isDirectory()) throw new NomaError('CONFLICT', `A folder named "${cleanName}" already exists.`);
  return { dir, target, relPath: relTarget };
}

export async function resolveDownload(serverDir: string, relPath: string): Promise<{ absPath: string; fileName: string; sizeBytes: number }> {
  const rel = normalizeRel(relPath);
  if (!rel) throw err.invalid('Choose a file.');
  const resolved = await safeResolveReal(serverDir, rel);
  const st = await fs.stat(resolved).catch(() => null);
  if (!st) throw err.notFound('That file');
  if (!st.isFile()) throw err.invalid('Only files can be downloaded.');
  return { absPath: resolved, fileName: path.basename(resolved), sizeBytes: st.size };
}

/** Maximum upload size from settings, capped to a sane upper bound. */
export function uploadLimitBytes(configured: number): number {
  return Math.min(Math.max(configured || 100 * 1024 * 1024, 1024 * 1024), 2 * 1024 * 1024 * 1024);
}

// ------------------------------------------------------------------ worlds

async function readLevelName(serverDir: string, fallback = 'world'): Promise<{ levelName: string; propertiesText: string | null }> {
  const propsPath = path.join(serverDir, 'server.properties');
  let text: string | null = null;
  try {
    text = await fs.readFile(propsPath, 'utf8');
  } catch {
    text = null;
  }
  const levelName = (text ? parsePropertiesText(text).values['level-name'] : '') || fallback;
  // Never allow a level name that escapes the server folder.
  const safe = validateLevelName(levelName, false);
  return { levelName: safe, propertiesText: text };
}

/** Bedrock keeps worlds under a worlds/ folder; Java keeps them next to server.properties. */
function worldsRoot(server: ServerRecord): string {
  return server.type === 'bedrock' ? path.join(server.dir, 'worlds') : server.dir;
}

export function validateLevelName(name: string, throwOnInvalid = true): string {
  const clean = name.trim();
  const valid = clean.length > 0 && clean.length <= 100 && !/[\\/:*?"<>|\0]/.test(clean) && clean !== '.' && clean !== '..' && !clean.startsWith('.') && !/[\x00-\x1f]/.test(clean);
  if (!valid) {
    if (throwOnInvalid) throw err.invalid('A world name cannot contain slashes, colons or special characters and cannot start with a dot.');
    return 'world';
  }
  return clean;
}

async function dirInfo(serverDir: string, folder: string, kind: WorldInfo['kind']): Promise<WorldInfo> {
  const full = path.join(serverDir, folder);
  const st = await fs.stat(full).catch(() => null);
  if (!st?.isDirectory()) {
    return { name: folder, folder, exists: false, sizeBytes: null, lastModified: null, kind };
  }
  const levelDat = await fs.stat(path.join(full, 'level.dat')).catch(() => null);
  const size = await getDirectorySize(full);
  return {
    name: folder,
    folder,
    exists: true,
    sizeBytes: size,
    lastModified: (levelDat?.mtime ?? st.mtime).toISOString(),
    kind,
  };
}

/**
 * Lists the main world, the Nether and the End (Minecraft's naming: <level>, <level>_nether,
 * <level>_the_end) and any other folders that contain a level.dat file.
 */
export async function listWorlds(server: ServerRecord): Promise<WorldInfo[]> {
  const serverDir = server.dir;
  const isBedrock = server.type === 'bedrock';
  const base = worldsRoot(server);
  const { levelName } = await readLevelName(serverDir, isBedrock ? 'Bedrock level' : 'world');
  if (isBedrock) {
    const worlds: WorldInfo[] = [await dirInfo(base, levelName, 'world')];
    const known = new Set([levelName]);
    const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || known.has(entry.name) || entry.name.startsWith('.')) continue;
      const hasLevelDat = await fs.stat(path.join(base, entry.name, 'level.dat')).then(() => true, () => false);
      if (hasLevelDat) worlds.push(await dirInfo(base, entry.name, 'custom'));
    }
    return worlds;
  }
  const worlds: WorldInfo[] = [
    await dirInfo(base, levelName, 'world'),
    await dirInfo(base, `${levelName}_nether`, 'nether'),
    await dirInfo(base, `${levelName}_the_end`, 'end'),
  ];
  const known = new Set(worlds.map((w) => w.folder));
  const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || known.has(entry.name) || entry.name.startsWith('.') || entry.name === 'plugins' || entry.name === 'mods' || entry.name === 'worlds') continue;
    const hasLevelDat = await fs.stat(path.join(base, entry.name, 'level.dat')).then(() => true, () => false);
    if (hasLevelDat) worlds.push(await dirInfo(base, entry.name, 'custom'));
  }
  return worlds;
}

function assertStoppedForWorldChange(running: boolean): void {
  if (running) {
    throw new NomaError('SERVER_ALREADY_RUNNING', 'Stop the server before changing worlds.', {
      hint: 'World files can only be changed safely while the server is offline.',
    });
  }
}

export { assertStoppedForWorldChange };

/** Renames a world folder. Renaming the main world also renames its Nether/End folders and updates level-name. */
export async function renameWorld(server: ServerRecord, folder: string, newName: string, running: boolean): Promise<{ worlds: WorldInfo[] }> {
  assertStoppedForWorldChange(running);
  const serverDir = server.dir;
  const isBedrock = server.type === 'bedrock';
  const base = worldsRoot(server);
  const clean = validateLevelName(newName);
  const { levelName, propertiesText } = await readLevelName(serverDir, isBedrock ? 'Bedrock level' : 'world');
  const worlds = await listWorlds(server);
  const world = worlds.find((w) => w.folder === folder && w.exists);
  if (!world) throw err.notFound('That world');
  if (clean === folder) return { worlds };
  const source = path.join(base, folder);
  if (world.kind === 'world') {
    const moves: Array<[string, string]> = [[folder, clean]];
    if (!isBedrock) {
      for (const suffix of ['_nether', '_the_end']) {
        if (await fs.stat(path.join(base, `${folder}${suffix}`)).then(() => true, () => false)) {
          moves.push([`${folder}${suffix}`, `${clean}${suffix}`]);
        }
      }
    }
    for (const [, target] of moves) {
      if (await fs.stat(path.join(base, target)).then(() => true, () => false)) {
        throw new NomaError('CONFLICT', `A folder named "${target}" already exists. Choose another name.`);
      }
    }
    for (const [from, to] of moves) {
      await fs.rename(path.join(base, from), path.join(base, to));
    }
    const newProps = setPropertiesText(propertiesText ?? '#Minecraft server properties\n', { 'level-name': clean }, isBedrock ? 'bedrock' : 'java');
    await atomicWrite(path.join(serverDir, 'server.properties'), newProps);
  } else {
    const target = path.join(base, clean);
    if (!isPathInside(base, target)) throw err.pathTraversal();
    if (await fs.stat(target).then(() => true, () => false)) {
      throw new NomaError('CONFLICT', `A folder named "${clean}" already exists. Choose another name.`);
    }
    await fs.rename(source, target);
  }
  void levelName;
  return { worlds: await listWorlds(server) };
}

export async function deleteWorld(server: ServerRecord, folder: string, running: boolean): Promise<{ worlds: WorldInfo[] }> {
  assertStoppedForWorldChange(running);
  const serverDir = server.dir;
  const base = worldsRoot(server);
  const worlds = await listWorlds(server);
  const world = worlds.find((w) => w.folder === folder && w.exists);
  if (!world) throw err.notFound('That world');
  const target = path.join(base, folder);
  if (!isPathInside(base, target) || path.resolve(target) === path.resolve(base) || path.resolve(target) === path.resolve(serverDir)) throw err.pathTraversal();
  await fs.rm(target, { recursive: true, force: false });
  return { worlds: await listWorlds(server) };
}

/**
 * Replaces a world folder with the contents of a zip archive. The archive must contain level.dat
 * either at its root or inside one top-level folder. Extraction happens in a staging folder first.
 */
export async function replaceWorldFromArchive(server: ServerRecord, folder: string, archivePath: string, running: boolean): Promise<{ worlds: WorldInfo[] }> {
  assertStoppedForWorldChange(running);
  const serverDir = path.resolve(server.dir);
  const base = worldsRoot(server);
  const cleanFolder = validateLevelName(folder);
  const verified = await verifyZipFile(archivePath);
  if (!verified.ok) {
    throw new NomaError('ARCHIVE_INVALID', 'That world archive is damaged or is not a zip file.', { details: verified.error });
  }
  const staging = path.join(path.dirname(serverDir), `.${path.basename(serverDir)}.world-${generateId()}`);
  const oldDir = path.join(path.dirname(serverDir), `.${path.basename(serverDir)}.world-old-${generateId()}`);
  try {
    await fs.mkdir(staging, { recursive: true });
    await extractZipToDirectory(archivePath, staging, { maxEntries: 100_000 });
    let source = staging;
    const rootHasLevel = await fs.stat(path.join(staging, 'level.dat')).then(() => true, () => false);
    if (!rootHasLevel) {
      const children = (await fs.readdir(staging, { withFileTypes: true })).filter((e) => !e.name.startsWith('.'));
      if (children.length === 1 && children[0]!.isDirectory()) {
        const inner = path.join(staging, children[0]!.name);
        if (await fs.stat(path.join(inner, 'level.dat')).then(() => true, () => false)) source = inner;
      }
    }
    if (!(await fs.stat(path.join(source, 'level.dat')).then(() => true, () => false))) {
      throw new NomaError('ARCHIVE_INVALID', 'This zip does not look like a Minecraft world.', {
        hint: 'The archive must contain level.dat at the top level or inside a single folder.',
      });
    }
    const dest = path.join(base, cleanFolder);
    if (!isPathInside(serverDir, dest)) throw err.pathTraversal();
    const existed = await fs.stat(dest).then((s) => s.isDirectory(), () => false);
    if (existed) await fs.rename(dest, oldDir);
    try {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      try {
        await fs.rename(source, dest);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EXDEV') {
          await fs.cp(source, dest, { recursive: true });
        } else {
          throw e;
        }
      }
    } catch (e) {
      if (existed) await fs.rename(oldDir, dest).catch(() => undefined);
      throw e;
    }
    if (existed) await fs.rm(oldDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    return { worlds: await listWorlds(server) };
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function getServerDiskInfo(dir: string): Promise<{ sizeBytes: number; freeBytes: number | null; totalBytes: number | null }> {
  const [sizeBytes, space] = await Promise.all([getDirectorySize(dir), getDiskSpace(dir)]);
  return { sizeBytes, freeBytes: space.freeBytes, totalBytes: space.totalBytes };
}

// ------------------------------------------------------------- fixed config files

export const EDITABLE_CONFIG_FILES = ['server.properties', 'whitelist.json', 'ops.json', 'banned-players.json', 'banned-ips.json', 'eula.txt'] as const;
export type EditableConfigFile = (typeof EDITABLE_CONFIG_FILES)[number];

export function resolveConfigFile(serverDir: string, file: string): string {
  if (!(EDITABLE_CONFIG_FILES as readonly string[]).includes(file)) {
    throw err.invalid('That configuration file cannot be edited here.');
  }
  const resolved = path.resolve(serverDir, file);
  if (!isPathInside(serverDir, resolved)) throw err.pathTraversal();
  return resolved;
}

export function validateConfigFileContent(file: EditableConfigFile, content: string): void {
  if (typeof content !== 'string') throw err.invalid('The file content is missing.');
  if (content.includes('\0') || content.length > 512 * 1024) throw err.invalid('The file content is too large or invalid.');
  if (file.endsWith('.json')) {
    try {
      const parsed = JSON.parse(content.replace(/^\uFEFF/, ''));
      if (!Array.isArray(parsed)) throw new Error('not an array');
    } catch {
      throw err.invalid(`${file} must contain valid JSON in the form of a list, for example [].`);
    }
  }
  if (file === 'server.properties') {
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
      if (!/[=:]/.test(trimmed)) {
        throw err.invalid(`server.properties has an invalid line: "${trimmed.slice(0, 60)}". Each line must look like key=value.`);
      }
    }
  }
}

export async function readConfigFile(serverDir: string, file: EditableConfigFile): Promise<{ exists: boolean; content: string }> {
  const resolved = resolveConfigFile(serverDir, file);
  try {
    const content = await fs.readFile(resolved, 'utf8');
    return { exists: true, content };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, content: '' };
    throw e;
  }
}

export async function writeConfigFile(serverDir: string, file: EditableConfigFile, content: string): Promise<void> {
  validateConfigFileContent(file, content);
  const resolved = resolveConfigFile(serverDir, file);
  const existing = await fs.lstat(resolved).catch(() => null);
  if (existing?.isSymbolicLink()) throw err.forbidden('That configuration file is a symbolic link.');
  await atomicWrite(resolved, content);
}

export { isEulaAcceptedText };
