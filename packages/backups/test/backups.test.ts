import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import yauzl from 'yauzl';
import {
  assertBackupDirOutsideServer,
  createBackupArchive,
  createZipFromDirectory,
  extractZipToDirectory,
  restoreBackupArchive,
  selectBackupsToPrune,
  shouldExcludeFromBackup,
  verifyZipFile,
} from '../src/index';

const dirs: string[] = [];
async function tmp(prefix = 'noma-backup-test-'): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
});

function crc32(buf: Buffer): number {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Builds a zip file by hand so tests can include hostile entry names and symlink modes. */
async function makeRawZip(file: string, entries: Array<{ name: string; data?: string; unixMode?: number }>): Promise<void> {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data ?? '', 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by UNIX
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(((e.unixMode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  await fs.writeFile(file, Buffer.concat([...localParts, centralBuf, eocd]));
}

function listZip(zipPath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('no zip'));
      const names: string[] = [];
      zip.on('entry', (e: yauzl.Entry) => {
        names.push(e.fileName);
        zip.readEntry();
      });
      zip.on('end', () => resolve(names));
      zip.readEntry();
    });
  });
}

async function makeServerDir(): Promise<{ dir: string; backupDir: string; parent: string }> {
  const parent = await tmp('noma-backup-parent-');
  const dir = path.join(parent, 'server');
  const backupDir = path.join(parent, 'backups');
  await fs.mkdir(path.join(dir, 'world', 'region'), { recursive: true });
  await fs.mkdir(path.join(dir, 'logs'), { recursive: true });
  await fs.mkdir(path.join(dir, '.noma'), { recursive: true });
  await fs.mkdir(path.join(dir, 'backups'), { recursive: true });
  await fs.writeFile(path.join(dir, 'server.jar'), 'jar-bytes');
  await fs.writeFile(path.join(dir, 'server.properties'), 'motd=Hello\n');
  await fs.writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
  await fs.writeFile(path.join(dir, 'world', 'level.dat'), 'LEVEL-DATA-ORIGINAL');
  await fs.writeFile(path.join(dir, 'world', 'region', 'r.0.0.mca'), Buffer.alloc(2048, 7));
  await fs.writeFile(path.join(dir, 'world', 'session.lock'), 'lock');
  await fs.writeFile(path.join(dir, 'logs', 'latest.log'), 'log line');
  await fs.writeFile(path.join(dir, '.noma', 'server.json'), '{}');
  await fs.writeFile(path.join(dir, 'backups', 'old.zip'), 'not really');
  await fs.writeFile(path.join(dir, 'thing.tmp'), 'temp');
  await fs.writeFile(path.join(dir, 'settings.yml'), 'a: 1\n');
  return { dir, backupDir, parent };
}

describe('zip engine', () => {
  it('creates, verifies and extracts a zip', async () => {
    const src = await tmp();
    await fs.writeFile(path.join(src, 'a.txt'), 'hello');
    await fs.mkdir(path.join(src, 'sub'), { recursive: true });
    await fs.writeFile(path.join(src, 'sub', 'b.bin'), Buffer.alloc(1000, 3));
    const zip = path.join(await tmp(), 'out.zip');
    const created = await createZipFromDirectory(src, zip);
    expect(created.entries).toBe(2);
    expect(created.sizeBytes).toBeGreaterThan(0);
    const verified = await verifyZipFile(zip);
    expect(verified).toMatchObject({ ok: true, entries: 3, error: null }); // 2 files + marker
    const dest = path.join(await tmp(), 'extracted');
    const result = await extractZipToDirectory(zip, dest);
    expect(result.entries).toBe(3);
    expect(await fs.readFile(path.join(dest, 'a.txt'), 'utf8')).toBe('hello');
    expect((await fs.stat(path.join(dest, 'sub', 'b.bin'))).size).toBe(1000);
  });

  it('reports damaged archives', async () => {
    const zip = path.join(await tmp(), 'x.zip');
    await makeRawZip(zip, [{ name: 'a.txt', data: 'hello world hello world hello world' }]);
    const buf = await fs.readFile(zip);
    // Corrupt the stored data while keeping the zip structure valid.
    buf[35] = buf[35]! ^ 0xff;
    await fs.writeFile(zip, buf);
    const verified = await verifyZipFile(zip);
    expect(verified.ok).toBe(false);
    const dest = path.join(await tmp(), 'x');
    await expect(extractZipToDirectory(zip, dest)).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
    const notZip = path.join(await tmp(), 'not.zip');
    await fs.writeFile(notZip, 'not a zip at all');
    expect((await verifyZipFile(notZip)).ok).toBe(false);
    await expect(extractZipToDirectory(notZip, dest)).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
  });

  it('rejects path traversal entries in archives (zip slip)', async () => {
    for (const badName of ['../evil.txt', 'world/../../evil.txt', '..\\evil.txt', '/etc/evil.txt', 'C:/evil.txt', 'C:\\evil.txt']) {
      const reachable = path.join(await tmp(), 'reach');
      const zip = path.join(reachable, 'evil.zip');
      await fs.mkdir(reachable, { recursive: true });
      await makeRawZip(zip, [
        { name: 'ok.txt', data: 'fine' },
        { name: badName, data: 'pwned' },
      ]);
      const verified = await verifyZipFile(zip);
      expect(verified.ok).toBe(false);
      const dest = path.join(reachable, 'dest');
      await expect(extractZipToDirectory(zip, dest)).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
      // Nothing escaped the destination folder.
      const siblings = await fs.readdir(reachable);
      expect(siblings.sort()).toEqual(['dest', 'evil.zip']);
      expect(await fs.readFile(path.join(dest, 'ok.txt'), 'utf8')).toBe('fine');
    }
  });

  it('rejects symlink entries and oversized archives', async () => {
    const dir = await tmp();
    const symlinkZip = path.join(dir, 'symlink.zip');
    await makeRawZip(symlinkZip, [{ name: 'link', data: '/etc/passwd', unixMode: 0o120777 }]);
    expect((await verifyZipFile(symlinkZip)).ok).toBe(true); // structurally valid, but extraction refuses it
    await expect(extractZipToDirectory(symlinkZip, path.join(dir, 'out'))).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });

    const bigZip = path.join(dir, 'big.zip');
    await makeRawZip(bigZip, [{ name: 'big.bin', data: 'x'.repeat(5000) }]);
    await expect(extractZipToDirectory(bigZip, path.join(dir, 'out2'), { maxTotalBytes: 100 })).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
    await expect(extractZipToDirectory(bigZip, path.join(dir, 'out3'), { maxEntries: 0 })).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
  });
});

describe('backup manager', () => {
  it('excludes logs, temp files, Noma metadata and backup folders from server backups', () => {
    for (const p of ['logs/latest.log', 'logs', '.noma/server.json', '.noma', 'world/session.lock', 'thing.tmp', 'cache/x', 'foo.part']) {
      expect(shouldExcludeFromBackup(p, false)).toBe(true);
    }
    // Folders with these names are skipped as a whole when the archive walks the folder tree.
    for (const dir of ['logs', '.noma', 'backups', 'backup', 'cache', 'temp', 'tmp']) {
      expect(shouldExcludeFromBackup(dir, true)).toBe(true);
    }
    for (const p of ['world/level.dat', 'world/region/r.0.0.mca', 'server.jar', 'server.properties', 'mods/a.jar', 'plugins/Essentials.jar', 'config/x.yml']) {
      expect(shouldExcludeFromBackup(p, false)).toBe(false);
    }
  });

  it('refuses a backup folder inside the server folder', async () => {
    const { dir } = await makeServerDir();
    expect(() => assertBackupDirOutsideServer(dir, path.join(dir, 'backups'))).toThrowError(/outside the server folder/i);
    expect(() => assertBackupDirOutsideServer(dir, dir)).toThrow();
    expect(() => assertBackupDirOutsideServer(dir, path.dirname(dir) + '/backups')).not.toThrow();
  });

  it('creates a verified backup with the right contents and sha256', async () => {
    const { dir, backupDir } = await makeServerDir();
    const backup = await createBackupArchive({ serverDir: dir, backupDir, name: 'Manual backup' });
    expect(backup.fileName).toMatch(/^backup-\d{8}-\d{6}-[a-z0-9]+\.zip$/);
    expect(backup.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(backup.entries).toBeGreaterThan(3);
    const names = await listZip(backup.filePath);
    for (const expected of ['server.jar', 'server.properties', 'eula.txt', 'world/level.dat', 'world/region/r.0.0.mca', 'settings.yml', '.noma-backup.json']) {
      expect(names).toContain(expected);
    }
    for (const excluded of ['logs/latest.log', '.noma/server.json', 'backups/old.zip', 'world/session.lock', 'thing.tmp']) {
      expect(names).not.toContain(excluded);
    }
    expect((await verifyZipFile(backup.filePath)).ok).toBe(true);
  });

  it('restores a backup and leaves a clean, working server folder', async () => {
    const { dir, backupDir } = await makeServerDir();
    const backup = await createBackupArchive({ serverDir: dir, backupDir, name: 'Before changes' });
    // Change, delete and add files after the backup
    await fs.writeFile(path.join(dir, 'world', 'level.dat'), 'MODIFIED-WORLD');
    await fs.rm(path.join(dir, 'server.properties'));
    await fs.writeFile(path.join(dir, 'junk.txt'), 'junk');
    await fs.mkdir(path.join(dir, 'newdir'), { recursive: true });
    await fs.writeFile(path.join(dir, 'newdir', 'x.txt'), 'x');

    const result = await restoreBackupArchive({ backupFilePath: backup.filePath, serverDir: dir });
    expect(result.entries).toBeGreaterThan(3);
    expect(await fs.readFile(path.join(dir, 'world', 'level.dat'), 'utf8')).toBe('LEVEL-DATA-ORIGINAL');
    expect(await fs.readFile(path.join(dir, 'server.properties'), 'utf8')).toBe('motd=Hello\n');
    expect(await fs.readFile(path.join(dir, 'settings.yml'), 'utf8')).toBe('a: 1\n');
    await expect(fs.access(path.join(dir, 'junk.txt'))).rejects.toThrow();
    await expect(fs.access(path.join(dir, 'newdir'))).rejects.toThrow();
    // No staging or old folders are left next to the server folder
    const siblings = (await fs.readdir(path.dirname(dir))).filter((n) => n !== 'server' && n !== 'backups');
    expect(siblings).toEqual([]);
  });

  it('does not change the server when the archive is invalid', async () => {
    const { dir } = await makeServerDir();
    const bad = path.join(path.dirname(dir), 'bad.zip');
    await fs.writeFile(bad, 'not a zip');
    await expect(restoreBackupArchive({ backupFilePath: bad, serverDir: dir })).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
    expect(await fs.readFile(path.join(dir, 'world', 'level.dat'), 'utf8')).toBe('LEVEL-DATA-ORIGINAL');
    const siblings = (await fs.readdir(path.dirname(dir))).filter((n) => n !== 'server' && n !== 'backups');
    expect(siblings).toEqual(['bad.zip']);
  });

  it('aborts the restore when validation fails and keeps the original server', async () => {
    const { dir, backupDir } = await makeServerDir();
    const backup = await createBackupArchive({ serverDir: dir, backupDir, name: 'x' });
    await fs.writeFile(path.join(dir, 'world', 'level.dat'), 'CURRENT');
    await expect(
      restoreBackupArchive({
        backupFilePath: backup.filePath,
        serverDir: dir,
        validate: async () => {
          throw new Error('not allowed');
        },
      }),
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
    expect(await fs.readFile(path.join(dir, 'world', 'level.dat'), 'utf8')).toBe('CURRENT');
  });

  it('selects the oldest backups for pruning', () => {
    const backups = [1, 2, 3, 4, 5].map((i) => ({ id: `b${i}`, createdAt: new Date(2026, 0, i).toISOString() }));
    expect(selectBackupsToPrune(backups, 2).map((b) => b.id)).toEqual(['b3', 'b2', 'b1']);
    expect(selectBackupsToPrune(backups, 10)).toEqual([]);
    expect(selectBackupsToPrune(backups, 0).map((b) => b.id).sort()).toEqual(['b1', 'b2', 'b3', 'b4']);
  });
});
