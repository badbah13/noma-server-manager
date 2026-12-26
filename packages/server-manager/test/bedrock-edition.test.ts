import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ServerRecord } from '@noma/shared';
import { ServerManager } from '../src/server-manager';
import { runHealthChecks, type HealthInput } from '../src/health';
import { createTempDir, getFreePort, wasmPath } from './helpers';

async function makeBedrockServer(prefix: string): Promise<{
  manager: ServerManager;
  server: ServerRecord;
  dir: string;
  dataDir: string;
  cleanup: () => Promise<void>;
}> {
  const dataDir = await createTempDir(`${prefix}-data-`);
  const dir = path.join(await createTempDir(`${prefix}-server-`), 'bedrock');
  const manager = await ServerManager.create({ dataDir, wasmPath, skipScheduler: true, appVersion: 'test' });
  const port = await getFreePort();
  const server = await manager.createServer({ name: 'Bedrock Test', type: 'bedrock', mcVersion: '1.26.71.1', dir, port, javaPath: '', memoryMb: 512, eulaAccepted: true });
  await fs.mkdir(path.join(dir, '.noma'), { recursive: true });
  await fs.mkdir(path.join(dir, 'worlds', 'Bedrock level'), { recursive: true });
  await fs.writeFile(path.join(dir, 'worlds', 'Bedrock level', 'level.dat'), 'bedrock level');
  await fs.writeFile(path.join(dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server'), 'binary');
  await fs.writeFile(
    path.join(dir, '.noma', 'server.json'),
    JSON.stringify({
      schema: 1,
      type: 'bedrock',
      mcVersion: '1.26.71.1',
      loaderVersion: null,
      build: null,
      installMethod: 'zip',
      jarFile: null,
      argsFile: null,
      installedAt: new Date().toISOString(),
    }),
  );
  await fs.writeFile(path.join(dir, 'server.properties'), `server-name=Bedrock Test\nserver-port=${port}\nlevel-name=Bedrock level\nallow-cheats=false\n`);
  manager.store.updateServer(server.id, { installed: true });
  const cleanup = async () => {
    await manager.shutdown().catch(() => undefined);
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(path.dirname(dir), { recursive: true, force: true }).catch(() => undefined);
  };
  return { manager, server: manager.getServer(server.id), dir, dataDir, cleanup };
}

describe('Bedrock Edition UI data', () => {
  it('uses Bedrock configuration definitions and saves Bedrock settings without Java keys', async () => {
    const ctx = await makeBedrockServer('noma-bedrock-config');
    try {
      const props = await ctx.manager.getProperties(ctx.server.id);
      expect(props.eulaAccepted).toBe(true);
      expect(props.definitions.some((d) => d.key === 'allow-cheats')).toBe(true);
      expect(props.definitions.some((d) => d.key === 'server-port')).toBe(true);
      expect(props.definitions.some((d) => d.key === 'motd')).toBe(false);
      expect(props.definitions.some((d) => d.key === 'online-mode')).toBe(true);
      expect(props.values['server-name']).toBe('Bedrock Test');
      expect(props.unknownKeys).not.toContain('allow-cheats');

      const saved = await ctx.manager.updateProperties(ctx.server.id, { difficulty: 'normal', 'allow-cheats': 'true' });
      expect(saved.view.values.difficulty).toBe('normal');
      expect(saved.view.values['allow-cheats']).toBe('true');
      await expect(ctx.manager.updateProperties(ctx.server.id, { gamemode: 'not-a-mode' })).rejects.toThrow();
      const raw = await fs.readFile(path.join(ctx.dir, 'server.properties'), 'utf8');
      expect(raw).toContain('difficulty=normal');
      expect(raw).toContain('allow-cheats=true');
      expect(raw).not.toContain('motd=');
    } finally {
      await ctx.cleanup();
    }
  }, 30_000);

  it('runs Bedrock health checks without Java, Java memory or EULA checks', async () => {
    const ctx = await makeBedrockServer('noma-bedrock-health');
    try {
      const checks = await ctx.manager.getHealth(ctx.server.id);
      const ids = checks.map((c) => c.id);
      expect(ids).not.toContain('java');
      expect(ids).not.toContain('java-arch');
      expect(ids).not.toContain('ram');
      expect(ids).not.toContain('eula');
      expect(checks.find((c) => c.id === 'server-files')?.level).toBe('ok');
      expect(checks.find((c) => c.id === 'world')?.level).toBe('ok');
      const port = checks.find((c) => c.id === 'port');
      expect(port?.level).toBe('ok');
      expect(port?.detail).toContain('UDP');
      const report = await ctx.manager.runDiagnostics(ctx.server.id);
      expect(report.text).toContain('Bedrock Dedicated Server');
      expect(report.text).not.toContain('Java:');
    } finally {
      await ctx.cleanup();
    }
  }, 30_000);

  it('keeps Java health checks for Java servers', async () => {
    const server = {
      id: 'srv_java',
      name: 'Java Test',
      type: 'vanilla',
      mcVersion: '1.21.11',
      javaPath: 'C:\\Java\\bin\\java.exe',
      memoryMb: 512,
      dir: 'C:\\server',
      eulaAccepted: true,
    } as ServerRecord;
    const input: HealthInput = {
      server,
      runtime: { status: 'stopped', playersOnline: [], playersMax: null, tps: null, cpuPercent: null, ramMb: null, uptimeSeconds: 0, pid: null, startedAt: null, stoppedAt: null, ready: false, restartAt: null, restartReason: null, lastError: null, crash: null, consoleSeq: 0, installing: false, installMessage: null } as unknown as HealthInput['runtime'],
      settings: { diskLowThresholdMb: 1024 } as HealthInput['settings'],
      backups: [{ id: 'b', createdAt: new Date().toISOString(), sizeBytes: 100 } as never],
      mods: [],
      plugins: [],
      system: { totalMemoryMb: 16384, freeMemoryMb: 8192 },
      java: { runtime: { path: server.javaPath, major: 21, version: '21', vendor: 'Test', architecture: 'amd64' } as never, compatibility: { compatible: true, message: 'ok' } as never, error: null },
      port: { available: true, message: 'Port 25565 is available.' },
      serverFiles: { ok: true, detail: 'Server jar found' },
      world: { exists: true, name: 'world', levelDat: true },
      eulaAccepted: true,
      latestCrashLog: null,
    };
    const checks = await runHealthChecks(input);
    const ids = checks.map((c) => c.id);
    expect(ids).toContain('java');
    expect(ids).toContain('java-arch');
    expect(ids).toContain('ram');
    expect(ids).toContain('eula');
  });

  it('lists, renames and deletes Bedrock worlds under the worlds folder', async () => {
    const ctx = await makeBedrockServer('noma-bedrock-worlds');
    try {
      await fs.mkdir(path.join(ctx.dir, 'worlds', 'Second world'), { recursive: true });
      await fs.writeFile(path.join(ctx.dir, 'worlds', 'Second world', 'level.dat'), 'second');
      const worlds = await ctx.manager.listWorlds(ctx.server.id);
      const main = worlds.find((w) => w.folder === 'Bedrock level');
      expect(main).toMatchObject({ exists: true, kind: 'world' });
      expect(worlds.find((w) => w.folder === 'Second world')).toMatchObject({ exists: true, kind: 'custom' });
      expect(worlds.some((w) => w.kind === 'nether' || w.kind === 'end')).toBe(false);

      const renamed = await ctx.manager.renameWorld(ctx.server.id, 'Bedrock level', 'Survival world');
      expect(renamed.find((w) => w.folder === 'Survival world')).toMatchObject({ exists: true, kind: 'world' });
      const raw = await fs.readFile(path.join(ctx.dir, 'server.properties'), 'utf8');
      expect(raw).toContain('level-name=Survival world');
      expect(await fs.stat(path.join(ctx.dir, 'worlds', 'Survival world', 'level.dat')).then(() => true, () => false)).toBe(true);

      const afterDelete = await ctx.manager.deleteWorld(ctx.server.id, 'Second world', { confirm: true });
      expect(afterDelete.some((w) => w.folder === 'Second world')).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  }, 30_000);
});
