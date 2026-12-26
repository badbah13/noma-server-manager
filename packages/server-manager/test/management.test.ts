import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import yazl from 'yazl';
import {
  createFolder,
  deleteEntry,
  listDirectory,
  prepareUpload,
  readFileContent,
  renameEntry,
  resolveDownload,
  writeFileContent,
} from '../src/files';
import { buildFakeServerJar, createFakeServerContext, findJavaFixture, waitFor, type FakeServerContext } from './helpers';
import { ServerManager } from '../src/server-manager';
import { wasmPath } from './helpers';

async function makeZip(file: string, entries: Record<string, string>): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const zip = new yazl.ZipFile();
  for (const [name, data] of Object.entries(entries)) zip.addBuffer(Buffer.from(data, 'utf8'), name);
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
  zip.end();
  await fs.writeFile(file, await done);
}

describe('configuration editing', () => {
  let ctx: FakeServerContext | null = null;
  afterEach(async () => {
    if (ctx) await ctx.cleanup();
    ctx = null;
  });

  it('reads properties with defaults, updates values and preserves unknown keys/comments', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    // Add a comment and an unknown key to the file.
    const file = path.join(dir, 'server.properties');
    const original = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, `# custom comment\nmy-odd-key=keep-this\n${original}`);
    const view = await manager.getProperties(server.id);
    expect(view.values.motd).toBe('Test Server');
    expect(view.values['max-players']).toBe('20');
    expect(view.eulaAccepted).toBe(true);
    expect(view.unknownKeys).toContain('my-odd-key');
    expect(view.definitions.some((d) => d.key === 'difficulty' && d.options?.includes('hard'))).toBe(true);

    const result = await manager.updateProperties(server.id, { motd: 'Updated MOTD', difficulty: 'hard', 'max-players': '30', 'view-distance': '8' });
    expect(result.view.values.motd).toBe('Updated MOTD');
    expect(result.view.values.difficulty).toBe('hard');
    expect(result.message).toBe('Saved.');
    // A stopped server needs no restart; the flag is only for running servers.
    expect(result.restartRequired).toBe(false);
    const text = await fs.readFile(file, 'utf8');
    expect(text).toContain('# custom comment');
    expect(text).toContain('my-odd-key=keep-this');
    expect(text).toContain('motd=Updated MOTD');
    expect(text).toContain('view-distance=8');

    await expect(manager.updateProperties(server.id, { difficulty: 'impossible' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(manager.updateProperties(server.id, { 'server-port': '99999' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(manager.updateProperties(server.id, { 'bad key': 'x' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await manager.getProperties(server.id)).values.difficulty).toBe('hard');
  });

  it('edits raw config files with validation and keeps the EULA flag in sync', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    const wl = await manager.getConfigFile(server.id, 'whitelist.json');
    expect(wl).toMatchObject({ exists: true, content: '[]' });
    await manager.saveConfigFile(server.id, 'whitelist.json', JSON.stringify([{ uuid: '11111111-1111-1111-1111-111111111111', name: 'Alex' }]));
    expect((await manager.getConfigFile(server.id, 'whitelist.json')).content).toContain('Alex');
    await expect(manager.saveConfigFile(server.id, 'whitelist.json', '{broken')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(manager.saveConfigFile(server.id, 'ops.json', '{"not":"an array"}')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(manager.saveConfigFile(server.id, 'server.properties', 'broken line without separator\n')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(manager.saveConfigFile(server.id, '../server.jar', 'x')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await manager.getConfigFile(server.id, 'whitelist.json')).content).toContain('Alex');

    await manager.saveConfigFile(server.id, 'eula.txt', 'eula=false\n');
    expect(manager.getServer(server.id).eulaAccepted).toBe(false);
    expect((await manager.getProperties(server.id)).eulaAccepted).toBe(false);
    await expect(manager.startServer(server.id)).rejects.toMatchObject({ code: 'EULA_NOT_ACCEPTED' });
    await manager.setEula(server.id, true);
    expect(manager.getServer(server.id).eulaAccepted).toBe(true);
    expect(await fs.readFile(path.join(dir, 'eula.txt'), 'utf8')).toContain('eula=true');
  });

  it('sends real player actions to the server and reads the updated files', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    // Offline: whitelist editing goes through files, commands are refused
    await expect(manager.playerAction(server.id, 'kick', 'Alex')).rejects.toMatchObject({ code: 'PROCESS_NOT_RUNNING' });
    await expect(manager.playerAction(server.id, 'op', 'bad name; stop')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(manager.playerAction(server.id, 'explode' as never, 'Alex')).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    // The fake server handles "whitelist add" and writes whitelist.json like the real server does.
    const wl = await manager.playerAction(server.id, 'whitelist-add', 'NewPlayer');
    expect(wl).toMatchObject({ sent: true, command: 'whitelist add NewPlayer' });
    // The server process may still be writing the file, so a half-written JSON document is retried.
    await waitFor(async () => {
      try {
        return JSON.parse(await fs.readFile(path.join(dir, 'whitelist.json'), 'utf8')).length > 0;
      } catch {
        return false;
      }
    }, 5000);
    const players = await manager.listPlayers(server.id);
    expect(players.find((p) => p.name === 'NewPlayer')).toMatchObject({ whitelisted: true });
    // OP sends the real command; this server does not answer with "Made ... operator" so it only needs to be accepted.
    const op = await manager.playerAction(server.id, 'op', 'Alex');
    expect(op.command).toBe('op Alex');
    const kick = await manager.playerAction(server.id, 'kick', 'Alex', { reason: 'bye' });
    expect(kick.command).toContain('kick Alex');
    await manager.stopServer(server.id);
  }, 40_000);
});

describe('backup and restore through the manager', () => {
  let ctx: FakeServerContext | null = null;
  afterEach(async () => {
    if (ctx) await ctx.cleanup();
    ctx = null;
  });

  it('creates a backup, protects restore with confirmation and always creates a safety backup', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    const backup = await manager.createBackup(server.id, { name: 'First backup', note: 'test note' });
    expect(backup).toMatchObject({ serverId: server.id, name: 'First backup', mcVersion: ctx.fixture.mcVersion, serverType: 'vanilla' });
    expect(backup.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(backup.sizeBytes).toBeGreaterThan(100);
    const stat = await fs.stat(backup.filePath);
    expect(stat.isFile()).toBe(true);
    expect(backup.filePath.startsWith(ctx.dataDir)).toBe(true);
    expect(manager.listBackups(server.id)).toHaveLength(1);
    expect(manager.getBackupForDownload(server.id, backup.id).filePath).toBe(backup.filePath);

    // Change the world and remove a file
    await fs.writeFile(path.join(dir, 'world', 'level.dat'), 'CHANGED-WORLD');
    await fs.rm(path.join(dir, 'server.properties'));

    await expect(manager.restoreBackup(server.id, backup.id, {})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const restored = await manager.restoreBackup(server.id, backup.id, { confirm: true });
    expect(restored.restoredBackupId).toBe(backup.id);
    expect(restored.safetyBackupId).not.toBe(backup.id);
    expect(restored.restoredAt).toBeTruthy();
    expect(await fs.readFile(path.join(dir, 'world', 'level.dat'), 'utf8')).toBe('fake level data');
    expect(await fs.readFile(path.join(dir, 'server.properties'), 'utf8')).toContain('motd=Test Server');

    const backups = manager.listBackups(server.id);
    expect(backups).toHaveLength(2);
    const safety = backups.find((b) => b.id === restored.safetyBackupId)!;
    expect(safety.name).toContain('Safety backup');
    expect(safety.note).toContain('First backup');
    // The safety backup contains the files as they were before the restore.
    await fs.access(safety.filePath);
    expect(safety.sizeBytes).toBeGreaterThan(0);

    // Delete a backup
    await manager.deleteBackup(server.id, restored.safetyBackupId);
    expect(manager.listBackups(server.id)).toHaveLength(1);
    await expect(fs.access(safety.filePath)).rejects.toThrow();

    // Pruning keeps the newest backups
    await manager.createBackup(server.id, { name: 'Second backup' });
    await manager.createBackup(server.id, { name: 'Third backup' });
    const pruned = await manager.pruneBackups(server.id, 2);
    expect(pruned.deleted).toBe(1);
    expect(manager.listBackups(server.id)).toHaveLength(2);
  }, 40_000);

  it('runs save-off/save-all before a backup of a running server and restarts after an online restore', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    const backup = await manager.createBackup(server.id, { name: 'Online backup' });
    const consoleText = manager.getConsole(server.id).lines.map((l) => l.text).join('\n');
    expect(consoleText).toContain('Saved the game');
    expect(backup.sizeBytes).toBeGreaterThan(100);

    await manager.sendCommand(server.id, 'say before restore');
    await fs.writeFile(path.join(dir, 'world', 'level.dat'), 'ONLINE-CHANGE');
    const restored = await manager.restoreBackup(server.id, backup.id, { confirm: true });
    expect(restored.restoredBackupId).toBe(backup.id);
    expect(await fs.readFile(path.join(dir, 'world', 'level.dat'), 'utf8')).toBe('fake level data');
    // The server was restarted after the restore
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    await manager.stopServer(server.id);
    expect(manager.getRuntime(server.id).status).toBe('stopped');
  }, 60_000);

  it('backup names and metadata are recorded in the activity log', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server } = ctx;
    const backup = await manager.createBackup(server.id, {});
    expect(backup.name).toBe('Manual backup');
    const activity = manager.listActivity(50, server.id).map((a) => a.type);
    expect(activity).toContain('backup_created');
  });
});

describe('scheduler', () => {
  let ctx: FakeServerContext | null = null;
  afterEach(async () => {
    if (ctx) await ctx.cleanup();
    ctx = null;
  });

  it('validates tasks, persists them across restarts and runs backup/command/announce tasks', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server } = ctx;
    expect(() => manager.scheduler.createTask(server.id, { name: 'Bad', kind: 'backup', cron: 'every day' })).toThrow();
    expect(() => manager.scheduler.createTask(server.id, { name: 'Bad', kind: 'explode' as never, cron: '0 4 * * *' })).toThrow();
    expect(() => manager.scheduler.createTask(server.id, { name: '', kind: 'backup', cron: '0 4 * * *' })).toThrow();
    expect(() => manager.scheduler.createTask(server.id, { name: 'Bad command', kind: 'command', cron: '0 4 * * *', payload: { command: 'say hi\nstop' } })).toThrow();

    const daily = manager.scheduler.createTask(server.id, { name: 'Daily backup', kind: 'backup', cron: '0 4 * * *' });
    const announce = manager.scheduler.createTask(server.id, { name: 'Announce', kind: 'announce', cron: '*/5 * * * *', payload: { message: 'Server restarting in 5 minutes.' } });
    const cmd = manager.scheduler.createTask(server.id, { name: 'Save', kind: 'command', cron: '*/15 * * * *', payload: { command: 'save-all' } });
    const restart = manager.scheduler.createTask(server.id, { name: 'Weekly restart', kind: 'restart', cron: '0 5 * * 0' });
    expect(daily.serverId).toBe(server.id);
    expect(announce.payload.message).toContain('restarting');

    const views = manager.scheduler.listTasks(server.id);
    expect(views).toHaveLength(4);
    for (const v of views) {
      expect(v.nextRunAt).toBeTruthy();
      expect(Date.parse(v.nextRunAt!)).toBeGreaterThan(Date.now() - 1000);
      expect(v.humanSchedule.length).toBeGreaterThan(3);
    }
    // "0 4 * * *" is at 04:00 local time
    const nextDaily = new Date(views.find((v) => v.id === daily.id)!.nextRunAt!);
    expect(nextDaily.getHours()).toBe(4);
    expect(nextDaily.getMinutes()).toBe(0);

    // Manual runs
    const backupRun = await manager.scheduler.executeTask(daily.id, true);
    expect(backupRun.ok).toBe(true);
    expect(backupRun.message).toContain('Backup created');
    expect(manager.listBackups(server.id)).toHaveLength(1);

    // Command tasks need a running server
    const offlineRun = await manager.scheduler.executeTask(announce.id, true);
    expect(offlineRun.ok).toBe(false);
    expect(offlineRun.message).toContain('Failed');

    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    const announceRun = await manager.scheduler.executeTask(announce.id, true);
    expect(announceRun.ok).toBe(true);
    await waitFor(() => manager.getConsole(server.id).lines.some((l) => l.text.includes('Server restarting in 5 minutes.')), 5000);
    const cmdRun = await manager.scheduler.executeTask(cmd.id, true);
    expect(cmdRun.ok).toBe(true);
    await waitFor(() => manager.getConsole(server.id).lines.some((l) => l.text.includes('Saved the game')), 5000);
    await manager.stopServer(server.id);

    const after = manager.scheduler.listTasks(server.id).find((t) => t.id === daily.id)!;
    expect(after.lastRunAt).toBeTruthy();
    expect(after.lastResult).toContain('Backup created');

    // Restart the manager on the same data directory: tasks must still be there.
    const dataDir = ctx.dataDir;
    await manager.shutdown();
    const again = await ServerManager.create({ dataDir, wasmPath, skipScheduler: true, appVersion: 'test' });
    try {
      const persisted = again.scheduler.listTasks(server.id);
      expect(persisted.map((t) => t.name).sort()).toEqual(['Announce', 'Daily backup', 'Save', 'Weekly restart']);
      // Invalid cron can be rejected on update too
      expect(() => again.scheduler.updateTask(daily.id, { cron: 'nope' })).toThrow();
      again.scheduler.updateTask(daily.id, { enabled: false });
      expect(again.scheduler.listTasks(server.id).find((t) => t.id === daily.id)!.enabled).toBe(false);
      again.scheduler.deleteTask(restart.id);
      expect(again.scheduler.listTasks(server.id)).toHaveLength(3);
    } finally {
      await again.shutdown();
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
      await fs.rm(path.dirname(ctx!.dir), { recursive: true, force: true }).catch(() => undefined);
      ctx = null; // already cleaned up
    }
  }, 60_000);
});

describe('monitoring, health, diagnostics and network info', () => {
  let ctx: FakeServerContext | null = null;
  afterEach(async () => {
    if (ctx) await ctx.cleanup();
    ctx = null;
  });

  it('returns real health checks, diagnostics and network information', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    const health = await manager.getHealth(server.id);
    expect(health.length).toBeGreaterThanOrEqual(8);
    const ids = health.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['java', 'java-arch', 'ram', 'disk', 'port', 'process', 'server-files', 'world', 'eula', 'backups']));
    for (const check of health) {
      expect(['ok', 'warn', 'error', 'info']).toContain(check.level);
      expect(check.label.length).toBeGreaterThan(0);
    }
    expect(health.find((c) => c.id === 'java')!.level).toBe('ok');
    expect(health.find((c) => c.id === 'port')!.level).toBe('ok');
    expect(health.find((c) => c.id === 'backups')!.level).toBe('warn');
    expect(health.find((c) => c.id === 'backups')!.detail.toLowerCase()).toContain('no backup');

    await manager.createBackup(server.id, { name: 'Health backup' });
    expect((await manager.getHealth(server.id)).find((c) => c.id === 'backups')!.level).toBe('ok');

    const diag = await manager.runDiagnostics(server.id);
    expect(diag.serverId).toBe(server.id);
    expect(diag.checks.length).toBeGreaterThanOrEqual(8);
    expect(diag.text).toContain('Diagnostics');
    expect(diag.text).toMatch(/Java \d+/);
    expect(diag.summary.length).toBeGreaterThan(0);

    const net = await manager.getNetworkInfo(server.id);
    expect(net.port).toBe(server.port);
    expect(net.localAddresses.length).toBeGreaterThan(0);
    expect(net.localAddresses[0]).toContain(String(server.port));
    expect(Array.isArray(net.lan)).toBe(true);
    expect(net.portAvailable).toBe(true);
    expect(net.selectedAddress).toBeTruthy();

    // Monitoring returns real samples after the first sampler tick (every 10 s) and a live latest snapshot.
    const monitoring = manager.getMonitoring(server.id, 3600_000);
    expect(Array.isArray(monitoring.history)).toBe(true);
    expect(monitoring.network === null || typeof monitoring.network.rxBytes === 'number').toBe(true);

    // Missing server files are reported as problems
    await fs.rm(path.join(dir, 'server.jar'));
    const diag2 = await manager.runDiagnostics(server.id);
    expect(diag2.checks.find((c) => c.id === 'server-files')!.level).not.toBe('ok');
  }, 30_000);
});

describe('worlds, files and profiles', () => {
  let ctx: FakeServerContext | null = null;
  afterEach(async () => {
    if (ctx) await ctx.cleanup();
    ctx = null;
  });

  it('lists, renames, replaces and deletes worlds with confirmations', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    const worlds = await manager.listWorlds(server.id);
    expect(worlds.find((w) => w.folder === 'world')).toMatchObject({ exists: true, kind: 'world' });
    expect(worlds.find((w) => w.folder === 'world_nether')).toMatchObject({ exists: false, kind: 'nether' });
    expect(worlds.find((w) => w.folder === 'world_the_end')).toMatchObject({ exists: false, kind: 'end' });
    expect(worlds.find((w) => w.folder === 'world')!.sizeBytes).toBeGreaterThan(0);

    // Rename the main world: the level-name property follows.
    const renamed = await manager.renameWorld(server.id, 'world', 'survival');
    expect(renamed.find((w) => w.folder === 'survival')).toMatchObject({ exists: true, kind: 'world' });
    expect(renamed.find((w) => w.folder === 'world')).toBeUndefined();
    expect(await fs.readFile(path.join(dir, 'server.properties'), 'utf8')).toContain('level-name=survival');
    await expect(manager.renameWorld(server.id, 'survival', '../evil')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(manager.renameWorld(server.id, 'missing-world', 'x')).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // Delete needs confirmation
    await fs.mkdir(path.join(dir, 'survival_nether'), { recursive: true });
    await fs.writeFile(path.join(dir, 'survival_nether', 'level.dat'), 'n');
    const withNether = await manager.listWorlds(server.id);
    expect(withNether.find((w) => w.folder === 'survival_nether')).toMatchObject({ exists: true, kind: 'nether' });
    await expect(manager.deleteWorld(server.id, 'survival_nether', {})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const afterDelete = await manager.deleteWorld(server.id, 'survival_nether', { confirm: true });
    expect(afterDelete.find((w) => w.folder === 'survival_nether')!.exists).toBe(false);

    // Replace a world from a zip archive
    const zip = path.join(path.dirname(dir), 'newworld.zip');
    await makeZip(zip, { 'level.dat': 'NEW-LEVEL-DATA', 'region/r.0.0.mca': 'region' });
    const replaced = await manager.replaceWorld(server.id, 'survival', zip);
    expect(replaced.find((w) => w.folder === 'survival')!.exists).toBe(true);
    expect(await fs.readFile(path.join(dir, 'survival', 'level.dat'), 'utf8')).toBe('NEW-LEVEL-DATA');
    // A zip without level.dat is refused and leaves the world untouched
    const badZip = path.join(path.dirname(dir), 'notworld.zip');
    await makeZip(badZip, { 'hello.txt': 'hi' });
    await expect(manager.replaceWorld(server.id, 'survival', badZip)).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
    expect(await fs.readFile(path.join(dir, 'survival', 'level.dat'), 'utf8')).toBe('NEW-LEVEL-DATA');

    // Worlds cannot be changed while the server runs
    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    await expect(manager.deleteWorld(server.id, 'survival', { confirm: true })).rejects.toMatchObject({ code: 'SERVER_ALREADY_RUNNING' });
    await manager.stopServer(server.id);
  }, 40_000);

  it('provides a server-scoped file manager', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    const listing = await listDirectory(dir, '');
    expect(listing.entries.some((e) => e.name === 'server.properties' && !e.isDirectory)).toBe(true);
    expect(listing.entries.some((e) => e.name === 'world' && e.isDirectory)).toBe(true);

    await writeFileContent(dir, 'notes/readme.txt', 'hello world');
    expect((await readFileContent(dir, 'notes/readme.txt')).content).toBe('hello world');
    await createFolder(dir, 'notes', 'archive');
    const renamed = await renameEntry(dir, 'notes/readme.txt', 'renamed.txt');
    expect(renamed.path).toBe('notes/renamed.txt');
    await expect(renameEntry(dir, 'notes/renamed.txt', '../escape.txt')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const download = await resolveDownload(dir, 'notes/renamed.txt');
    expect(download.fileName).toBe('renamed.txt');
    expect(download.sizeBytes).toBe(11);
    const upload = await prepareUpload(dir, 'notes', 'upload.txt');
    expect(upload.relPath).toBe('notes/upload.txt');
    for (const bad of ['../evil.txt', 'a/b.txt', '..', 'CON']) {
      await expect(prepareUpload(dir, 'notes', bad)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    // .noma is managed by Noma and cannot be changed
    await expect(writeFileContent(dir, '.noma/server.json', '{}')).rejects.toMatchObject({ code: 'FORBIDDEN_PATH' });
    await expect(deleteEntry(dir, '.noma')).rejects.toMatchObject({ code: 'FORBIDDEN_PATH' });
    await deleteEntry(dir, 'notes/renamed.txt');
    await fs.access(path.join(dir, 'notes', 'archive'));
    void manager;
    void server;
  });

  it('creates, duplicates and applies server profiles', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server } = ctx;
    const profile = manager.createProfile({ name: 'Production', description: 'Live settings', memoryMb: 1024, jvmArgs: ['-XX:+UseG1GC'], startupArgs: ['nogui'], env: { NOMA_TEST_ENV: '1' } });
    expect(profile).toMatchObject({ name: 'Production', memoryMb: 1024, jvmArgs: ['-XX:+UseG1GC'] });
    expect(manager.listProfiles().some((p) => p.id === profile.id)).toBe(true);
    const copy = manager.duplicateProfile(profile.id);
    expect(copy.id).not.toBe(profile.id);
    expect(copy.name).toContain('Production');
    expect(copy).toMatchObject({ memoryMb: 1024, jvmArgs: ['-XX:+UseG1GC'], env: { NOMA_TEST_ENV: '1' } });
    expect(() => manager.createProfile({ name: 'Bad', memoryMb: 999_999 })).toThrow();
    expect(() => manager.createProfile({ name: 'Bad', jvmArgs: ['-javaagent:/tmp/x.jar'] })).toThrow();
    expect(() => manager.createProfile({ name: 'Bad', env: { 'BAD-KEY': 'x' } })).toThrow();

    const applied = await manager.applyProfile(server.id, copy.id);
    expect(applied.memoryMb).toBe(1024);
    expect(applied.jvmArgs).toEqual(['-XX:+UseG1GC']);
    expect(applied.env).toEqual({ NOMA_TEST_ENV: '1' });
    expect(applied.profileId).toBe(copy.id);
    await expect(manager.applyProfile(server.id, 'profile_missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });

    manager.updateProfile(copy.id, { name: 'Production EU', memoryMb: 1536 });
    expect(manager.getProfile(copy.id)).toMatchObject({ name: 'Production EU', memoryMb: 1536 });
    manager.deleteProfile(copy.id);
    expect(manager.listProfiles().some((p) => p.id === copy.id)).toBe(false);
  });
});

describe('importing an existing server', () => {
  let tempRoots: string[] = [];
  afterEach(async () => {
    for (const d of tempRoots) await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
    tempRoots = [];
  });

  it('inspects without changing files, imports and starts the imported server', async () => {
    const fixture = await findJavaFixture();
    if (!fixture) return;
    const jar = await buildFakeServerJar(fixture);
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-import-data-'));
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-import-'));
    tempRoots.push(dataDir, root);
    // The folder name says "vanilla server" so detection can use the name when the jar has no known main class.
    const dir = path.join(root, 'my-vanilla-server');
    await fs.mkdir(path.join(dir, 'world'), { recursive: true });
    await fs.mkdir(path.join(dir, 'mods'), { recursive: true });
    await fs.writeFile(path.join(dir, 'server.jar'), jar);
    await fs.writeFile(path.join(dir, 'server.properties'), `level-name=world\nserver-port=25575\nmax-players=15\nmotd=Imported\n`);
    await fs.writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
    await fs.writeFile(path.join(dir, 'world', 'level.dat'), 'imported world');
    await fs.writeFile(path.join(dir, 'mods', 'some-mod.jar'), 'not a real mod');

    const before = (await fs.readdir(dir)).sort();
    const manager = await ServerManager.create({ dataDir, wasmPath, skipScheduler: true, appVersion: 'test' });
    try {
      const detection = await manager.inspectImport(dir);
      expect(detection).toMatchObject({
        valid: true,
        type: 'vanilla',
        mcVersion: fixture.mcVersion,
        world: 'world',
        port: 25575,
        maxPlayers: 15,
        eula: true,
        mods: 1,
      });
      expect(detection.javaMajorRequired).toBe(fixture.major);
      // Detection must never change the original server folder
      expect((await fs.readdir(dir)).sort()).toEqual(before);
      expect(await fs.readFile(path.join(dir, 'world', 'level.dat'), 'utf8')).toBe('imported world');
      await expect(fs.access(path.join(dir, '.noma'))).rejects.toThrow();

      await expect(manager.inspectImport(path.join(root, 'missing'))).resolves.toMatchObject({ valid: false });

      const imported = await manager.importServer({ path: dir, name: 'Imported Server', javaPath: fixture.javaPath, memoryMb: 512 });
      expect(imported).toMatchObject({ name: 'Imported Server', type: 'vanilla', mcVersion: fixture.mcVersion, dir: path.resolve(dir), installed: true, port: 25575, memoryMb: 512 });
      expect(manager.getRuntime(imported.id).status).toBe('stopped');
      // The original world file is still there after the import
      expect(await fs.readFile(path.join(dir, 'world', 'level.dat'), 'utf8')).toBe('imported world');

      await manager.startServer(imported.id);
      await waitFor(() => manager.getRuntime(imported.id).status === 'online', 15_000);
      await manager.stopServer(imported.id);
      expect(manager.getRuntime(imported.id).status).toBe('stopped');
    } finally {
      await manager.shutdown();
    }
  }, 60_000);
});
