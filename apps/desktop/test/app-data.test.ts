import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDataDeletePlan, isSafeDataDeleteTarget, type AppDataDeletePlan } from '@noma/shared';
import { deleteNomaDataFolders } from '../src/app-data';

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function writeFile(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, 'utf8');
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

interface Fixture {
  root: string;
  dataDir: string;
  localAppData: string;
  outsideLauncherInstance: string;
  customBackup: string;
  externalServer: string;
}

async function makeFixture(): Promise<Fixture> {
  const root = await tempDir('noma-data-delete-');
  const dataDir = path.join(root, 'Roaming', 'NomaServerManager');
  const localAppData = path.join(root, 'Local');
  const runtime = path.join(localAppData, 'NomaServerManagerRuntime');
  const outsideLauncherInstance = path.join(root, 'Outside', 'Minecraft Launcher', 'instances', 'survival', 'world', 'level.dat');
  const customBackup = path.join(root, 'Outside', 'MyOwnBackups', 'keep-me.zip');
  const externalServer = path.join(root, 'Outside', 'ChosenServerFolder', 'world', 'level.dat');

  await writeFile(path.join(dataDir, 'noma.db'), 'database');
  await writeFile(path.join(dataDir, 'secrets.key'), 'secret');
  await writeFile(path.join(dataDir, 'daemon.json'), 'daemon');
  await writeFile(path.join(dataDir, 'backups', 'srv_1', 'backup.zip'), 'backup');
  await writeFile(path.join(dataDir, 'servers', 'my-world', 'world', 'level.dat'), 'world');
  await writeFile(path.join(dataDir, 'servers', 'my-world', 'server.properties'), 'motd=My Server');
  await writeFile(path.join(dataDir, 'runtimes', 'java-21', 'bin', 'java.exe'), 'java');
  await writeFile(path.join(dataDir, 'logs', 'application', 'noma.log'), 'log');
  await writeFile(path.join(dataDir, 'cache', 'download.tmp'), 'cache');
  await writeFile(path.join(runtime, 'repair', 'Noma-Server-Manager-Setup-1.0.4.exe'), 'setup download');
  await writeFile(path.join(runtime, 'repair', 'noma-repair.ps1'), 'helper');
  await writeFile(path.join(runtime, 'runtime', '1.0.4', 'NomaRuntime.exe'), 'runtime copy');
  await writeFile(path.join(localAppData, 'noma-updater', 'installer.exe'), 'old update');
  await writeFile(path.join(localAppData, '@nomadesktop-updater', 'installer.exe'), 'update cache');
  await writeFile(outsideLauncherInstance, 'launcher world');
  await writeFile(customBackup, 'custom backup');
  await writeFile(externalServer, 'external world');

  return { root, dataDir, localAppData, outsideLauncherInstance, customBackup, externalServer };
}

describe('Noma data delete execution', () => {
  it('reset deletes the Noma data folder and keeps help tools and all folders outside Noma', async () => {
    const f = await makeFixture();
    const plan = buildDataDeletePlan({ scope: 'reset', dataDir: f.dataDir, localAppData: f.localAppData });
    const result = await deleteNomaDataFolders(plan);
    expect(result.ok).toBe(true);
    expect(result.scope).toBe('reset');
    expect(await exists(f.dataDir)).toBe(false);
    expect(await exists(path.join(f.localAppData, 'NomaServerManagerRuntime', 'repair', 'noma-repair.ps1'))).toBe(true);
    expect(await exists(path.join(f.localAppData, 'noma-updater', 'installer.exe'))).toBe(true);
    expect(await fs.readFile(f.outsideLauncherInstance, 'utf8')).toBe('launcher world');
    expect(await fs.readFile(f.customBackup, 'utf8')).toBe('custom backup');
    expect(await fs.readFile(f.externalServer, 'utf8')).toBe('external world');
  });

  it('delete-all removes data, backups, downloads and helper tools but never launcher or instance folders', async () => {
    const f = await makeFixture();
    const plan = buildDataDeletePlan({ scope: 'delete-all', dataDir: f.dataDir, localAppData: f.localAppData });
    const result = await deleteNomaDataFolders(plan);
    expect(result.ok).toBe(true);
    expect(result.scope).toBe('delete-all');
    expect(await exists(f.dataDir)).toBe(false);
    expect(await exists(path.join(f.localAppData, 'NomaServerManagerRuntime'))).toBe(false);
    expect(await exists(path.join(f.localAppData, 'noma-updater'))).toBe(false);
    expect(await exists(path.join(f.localAppData, '@nomadesktop-updater'))).toBe(false);
    expect(await fs.readFile(f.outsideLauncherInstance, 'utf8')).toBe('launcher world');
    expect(await fs.readFile(f.customBackup, 'utf8')).toBe('custom backup');
    expect(await fs.readFile(f.externalServer, 'utf8')).toBe('external world');
  });

  it('refuses any target that is not exactly in the safe plan', async () => {
    const f = await makeFixture();
    const plan = buildDataDeletePlan({ scope: 'delete-all', dataDir: f.dataDir, localAppData: f.localAppData });
    const outside = path.join(f.root, 'Outside');
    expect(isSafeDataDeleteTarget(plan, outside)).toBe(false);
    const tampered: AppDataDeletePlan = {
      ...plan,
      targets: [...plan.targets, { id: 'evil', title: 'Outside', description: 'Must not be deleted', path: outside }],
    };
    const result = await deleteNomaDataFolders(tampered);
    expect(result.ok).toBe(false);
    expect(result.failed.some((x) => x.path === path.resolve(outside))).toBe(true);
    expect(await fs.readFile(f.outsideLauncherInstance, 'utf8')).toBe('launcher world');
    expect(await fs.readFile(f.externalServer, 'utf8')).toBe('external world');
  });
});

describe('Windows uninstaller keep-default rule', () => {
  it('keeps data by default and only deletes when Delete is selected in the normal uninstaller', async () => {
    const nsh = await fs.readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
    expect(nsh).toContain('StrCpy $nomaDataChoice "0"');
    expect(nsh).toContain('${NSD_Check} $nomaKeepDataRadio');
    expect(nsh).toContain('If} $nomaDataChoice == "1"');
    expect(nsh).toContain('IfNot} ${isUpdated}');
    expect(nsh).toContain('Stop any running Minecraft server before deleting data');
    expect(nsh).toContain('$APPDATA\\NomaServerManager');
    expect(nsh).toContain('$LOCALAPPDATA\\NomaServerManagerRuntime');
    expect(nsh).toContain('$LOCALAPPDATA\\noma-updater');
    expect(nsh).toContain('$LOCALAPPDATA\\@nomadesktop-updater');
    expect(nsh).toContain('Never deleted: server folders outside Noma');
    const ps1 = await fs.readFile(new URL('../build/stop-noma-service.ps1', import.meta.url), 'utf8');
    expect(ps1).toContain('/api/daemon/shutdown');
  });
});
