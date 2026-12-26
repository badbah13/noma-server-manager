import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import yazl from 'yazl';
import { JsonCache } from '../src/cache';
import { TTL } from '../src/cache';
import { buildLaunchCommand, findArgsFile, installServerSoftware } from '../src/installer';
import { detectServer } from '../src/detect';
import {
  buildPlayerEntries,
  parseBannedPlayers,
  parseListResponse,
  parseOps,
  parsePlaytimeSeconds,
  parseUserCache,
  parseWhitelist,
  readPlayerDataFiles,
} from '../src/players';
import { isEulaAcceptedText, parsePropertiesText, setPropertiesText, validatePropertyValue } from '../src/properties';
import { parseModJar, scanMods } from '../src/mods';
import { parsePluginJar, scanPlugins } from '../src/plugins';
import { readZipEntry } from '../src/jar';
import { checkModrinthUpdates, searchModrinth } from '../src/content';
import { listVersions, resolveVersion, mcVersionFromNeoForge, neoforgePrefixForMc, neoforgeVersionsForMc } from '../src/versions';
import type { ProviderContext } from '../src/versions/types';
import { downloadFile } from '../src/http';
import { scanMods as _scanMods } from '../src/mods';

const netEnabled = process.env.NOMA_SKIP_NETWORK !== '1';

async function makeJar(file: string, entries: Record<string, string | Buffer>): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const zip = new yazl.ZipFile();
  for (const [name, data] of Object.entries(entries)) {
    zip.addBuffer(typeof data === 'string' ? Buffer.from(data, 'utf8') : data, name);
  }
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
  zip.end();
  await fs.writeFile(file, await done);
  return file;
}

async function snapshotTree(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      const st = await fs.lstat(full);
      out.push(`${path.relative(root, full)}|${st.size}|${st.mtimeMs}`);
      if (e.isDirectory()) await walk(full);
    }
  };
  await walk(root);
  return out;
}

describe('server.properties parsing and editing', () => {
  it('preserves comments, unknown keys, order and line endings when changing values', () => {
    const original = ['#Minecraft server properties', '# a comment', 'motd=Old MOTD', 'view-distance=12', 'my-custom-key=keep me', 'difficulty=easy', ''].join('\r\n');
    const updated = setPropertiesText(original, { motd: 'New MOTD', difficulty: 'hard', 'new-key': 'hello' });
    expect(updated).toContain('#Minecraft server properties\r\n');
    expect(updated).toContain('# a comment\r\n');
    expect(updated).toContain('motd=New MOTD\r\n');
    expect(updated).toContain('difficulty=hard\r\n');
    expect(updated).toContain('view-distance=12\r\n');
    expect(updated).toContain('my-custom-key=keep me\r\n');
    expect(updated).toContain('new-key=hello');
    const parsed = parsePropertiesText(updated);
    expect(parsed.values.motd).toBe('New MOTD');
    expect(parsed.values['my-custom-key']).toBe('keep me');
    expect(parsed.values['new-key']).toBe('hello');
    // Unknown keys are reported by the view but never dropped.
    expect(parsed.keys).toContain('my-custom-key');
  });

  it('parses escaped and alternate separators', () => {
    const parsed = parsePropertiesText('a=b\nc : d\ne f\n#comment\ng=hello\\:world\n');
    expect(parsed.values.a).toBe('b');
    expect(parsed.values.c).toBe('d');
    expect(parsed.values.e).toBe('f');
    expect(parsed.values.g).toBe('hello:world');
    expect(parsed.keys).not.toContain('#comment');
  });

  it('validates values for known properties', () => {
    expect(validatePropertyValue('difficulty', 'hard')).toBe('hard');
    expect(() => validatePropertyValue('difficulty', 'impossible')).toThrow();
    expect(() => validatePropertyValue('pvp', 'yes')).toThrow();
    expect(validatePropertyValue('max-players', '50')).toBe('50');
    expect(() => validatePropertyValue('max-players', 'many')).toThrow();
    expect(() => validatePropertyValue('view-distance', '500')).toThrow();
    expect(() => validatePropertyValue('server-port', '70000')).toThrow();
    expect(() => validatePropertyValue('motd', 'line\nbreak\0x')).not.toThrow();
    expect(() => setPropertiesText('motd=x', { 'bad key': 'y' })).toThrow();
  });

  it('reads the EULA flag strictly', () => {
    expect(isEulaAcceptedText('eula=true')).toBe(true);
    expect(isEulaAcceptedText('eula=false')).toBe(false);
    expect(isEulaAcceptedText('# eula=true')).toBe(false);
    expect(isEulaAcceptedText('')).toBe(false);
  });
});

describe('player file parsing', () => {
  it('parses whitelist, ops, bans and usercache JSON', () => {
    const uuid = '11111111-1111-1111-1111-111111111111';
    expect(parseWhitelist(JSON.stringify([{ uuid, name: 'Alex' }, { name: '  Steve ' }, { name: '' }]))).toEqual([
      { name: 'Alex', uuid },
      { name: 'Steve', uuid: null },
    ]);
    expect(parseOps(JSON.stringify([{ uuid, name: 'Alex', level: 4 }, { name: 'Bob', level: 99 }]))).toEqual([
      { name: 'Alex', uuid, level: 4 },
      { name: 'Bob', uuid: null, level: 4 },
    ]);
    expect(parseBannedPlayers(JSON.stringify([{ uuid, name: 'Griefer', reason: 'griefing', expires: 'forever' }]))).toEqual([
      { name: 'Griefer', uuid, reason: 'griefing', expires: 'forever' },
    ]);
    expect(parseUserCache(JSON.stringify([{ name: 'Alex', uuid }]))).toEqual([{ name: 'Alex', uuid }]);
    // Malformed files never crash the manager
    expect(parseWhitelist('{not json')).toEqual([]);
    expect(parseOps('null')).toEqual([]);
    expect(parseBannedPlayers(null)).toEqual([]);
    expect(parseUserCache('[{"name":"X","uuid":"not-a-uuid"}]')).toEqual([{ name: 'X', uuid: null }]);
  });

  it('parses play time from vanilla stats', () => {
    expect(parsePlaytimeSeconds(JSON.stringify({ stats: { 'minecraft:custom': { 'minecraft:play_time': 72000 } } }))).toBe(3600);
    expect(parsePlaytimeSeconds(JSON.stringify({ 'stat.playOneMinute': 1200 }))).toBe(60);
    expect(parsePlaytimeSeconds('garbage')).toBeNull();
    expect(parsePlaytimeSeconds(JSON.stringify({ stats: {} }))).toBeNull();
  });

  it('parses the list command output (old and new wording)', () => {
    expect(parseListResponse('There are 2 of a max of 20 players online: Alex, Steve')).toEqual({ online: 2, max: 20, players: ['Alex', 'Steve'] });
    expect(parseListResponse('There are 0 of a max of 20 players online:')).toEqual({ online: 0, max: 20, players: [] });
    expect(parseListResponse('There are 3/10 players online: A, B, C')).toEqual({ online: 3, max: 10, players: ['A', 'B', 'C'] });
    expect(parseListResponse('Nothing here')).toBeNull();
  });

  it('merges real player files into one player list', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-players-'));
    try {
      const uuid = '11111111-1111-1111-1111-111111111111';
      const uuid2 = '22222222-2222-2222-2222-222222222222';
      await fs.writeFile(path.join(dir, 'whitelist.json'), JSON.stringify([{ uuid, name: 'Alex' }]));
      await fs.writeFile(path.join(dir, 'ops.json'), JSON.stringify([{ uuid, name: 'Alex', level: 4 }]));
      await fs.writeFile(path.join(dir, 'banned-players.json'), JSON.stringify([{ uuid: uuid2, name: 'Griefer', reason: 'grief', expires: 'forever' }]));
      await fs.writeFile(path.join(dir, 'usercache.json'), JSON.stringify([{ name: 'Alex', uuid }, { name: 'Griefer', uuid: uuid2 }, { name: 'UnknownWithoutUuid' }]));
      await fs.mkdir(path.join(dir, 'world', 'stats'), { recursive: true });
      await fs.mkdir(path.join(dir, 'world', 'playerdata'), { recursive: true });
      await fs.writeFile(path.join(dir, 'world', 'stats', `${uuid}.json`), JSON.stringify({ stats: { 'minecraft:custom': { 'minecraft:play_time': 144000 } } }));
      await fs.writeFile(path.join(dir, 'world', 'playerdata', `${uuid}.dat`), 'x');
      const files = await readPlayerDataFiles(dir);
      expect(files.ops).toContain('Alex');
      const players = await buildPlayerEntries({ serverDir: dir, worldName: 'world', onlineNames: ['Alex', 'Newbie'] });
      const alex = players.find((p) => p.name === 'Alex')!;
      expect(alex).toMatchObject({ uuid, online: true, op: true, opLevel: 4, whitelisted: true, banned: false, playtimeSeconds: 7200, source: 'usercache' });
      expect(alex.lastSeen).not.toBeNull();
      const griefer = players.find((p) => p.name === 'Griefer')!;
      expect(griefer).toMatchObject({ banned: true, banReason: 'grief', online: false, whitelisted: false });
      const newbie = players.find((p) => p.name === 'Newbie')!;
      expect(newbie).toMatchObject({ online: true, whitelisted: false, uuid: null });
      // UnknownWithoutUuid entries from usercache are skipped (no UUID to trust)
      expect(players.find((p) => p.name === 'UnknownWithoutUuid')).toBeUndefined();
      // Online players are sorted first
      expect(players[0]!.online || players[1]!.online).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('mod and plugin detection', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-content-'));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('reads Fabric mod metadata and detects incompatible versions', async () => {
    const modsDir = path.join(dir, 'mods');
    await makeJar(path.join(modsDir, 'sodium.jar'), {
      'fabric.mod.json': JSON.stringify({
        schemaVersion: 1,
        id: 'sodium',
        name: 'Sodium',
        version: '0.6.13',
        description: 'Rendering engine',
        authors: ['CaffeineMC'],
        depends: { minecraft: '>=1.21.4 <1.22', fabricloader: '>=0.16', java: '>=21' },
      }),
    });
    await makeJar(path.join(modsDir, 'oldmod.jar.disabled'), {
      'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id: 'oldmod', name: 'Old Mod', version: '1.0', depends: { minecraft: '1.20.x' } }),
    });
    await makeJar(path.join(modsDir, 'broken.jar'), { 'not-meta.txt': 'hello' });

    const parsed = await parseModJar(path.join(modsDir, 'sodium.jar'));
    expect(parsed).toMatchObject({ format: 'fabric', modId: 'sodium', name: 'Sodium', version: '0.6.13', authors: ['CaffeineMC'] });
    expect(parsed.issues).toEqual([]);

    const records = await scanMods(dir, { type: 'fabric', mcVersion: '1.21.11', loaderVersion: '0.20.1', javaMajor: 21 });
    expect(records).toHaveLength(3);
    const sodium = records.find((r) => r.name === 'Sodium')!;
    expect(sodium).toMatchObject({ enabled: true, compatible: true, issues: [] });
    expect(sodium.mcVersions).toContain('>=1.21.4 <1.22');
    expect(sodium.loaders).toEqual(['fabric']);
    expect(sodium.sha512).toMatch(/^[0-9a-f]{128}$/);
    const old = records.find((r) => r.name === 'Old Mod')!;
    expect(old.enabled).toBe(false);
    expect(old.compatible).toBe(false);
    expect(old.issues.join(' ')).toContain('Requires Minecraft 1.20.x');
    const broken = records.find((r) => r.fileName === 'broken.jar')!;
    expect(broken.compatible).toBe(false);
    expect(broken.issues.length).toBeGreaterThan(0);
    expect(broken.issues.join(' ')).toContain('No Fabric, Forge or NeoForge metadata');
  });

  it('reads Forge and NeoForge mods.toml metadata', async () => {
    const neoRoot = path.join(dir, 'neo-root');
    const modsDir = path.join(neoRoot, 'mods');
    await fs.mkdir(modsDir, { recursive: true });
    await makeJar(path.join(modsDir, 'example-neoforge.jar'), {
      'META-INF/neoforge.mods.toml': `
modLoader="javafml"
loaderVersion="[4,)"
license="MIT"
[[mods]]
modId="examplemod"
version="2.1.0"
displayName="Example Mod"
description="A test mod"
authors="Tester"
[[dependencies.examplemod]]
modId="minecraft"
mandatory=true
versionRange="[1.21.4,1.22)"
ordering="NORMAL"
side="BOTH"
[[dependencies.examplemod]]
modId="neoforge"
mandatory=true
versionRange="[21.4,)"
ordering="NORMAL"
side="BOTH"
`,
    });
    const parsed = await parseModJar(path.join(modsDir, 'example-neoforge.jar'));
    expect(parsed).toMatchObject({ format: 'neoforge', modId: 'examplemod', name: 'Example Mod', version: '2.1.0' });
    const ok = await scanMods(neoRoot, { type: 'neoforge', mcVersion: '1.21.4', loaderVersion: '21.4.161' });
    expect(ok).toHaveLength(1);
    const rec = ok[0]!;
    expect(rec.compatible).toBe(true);
    expect(rec.mcVersions).toEqual(['[1.21.4,1.22)']);
    const wrong = await scanMods(neoRoot, { type: 'neoforge', mcVersion: '1.20.4', loaderVersion: '20.4.1' });
    const wrongRec = wrong[0]!;
    expect(wrongRec.compatible).toBe(false);
    expect(wrongRec.issues.join(' ')).toContain('Requires Minecraft');
    const onForge = await scanMods(neoRoot, { type: 'forge', mcVersion: '1.21.4', loaderVersion: '47.2.0' });
    expect(onForge[0]!.issues.join(' ')).toContain('NeoForge');
  });

  it('reads plugin.yml and flags API incompatibility and wrong server type', async () => {
    const pluginsDir = path.join(dir, 'plugins');
    await makeJar(path.join(pluginsDir, 'essentials.jar'), {
      'plugin.yml': 'name: EssentialsX\nversion: 2.22.1\nmain: com.earth2me.essentials.Essentials\ndescription: Essential commands\nauthor: EssentialsX Team\napi-version: 1.21\n',
    });
    await makeJar(path.join(pluginsDir, 'future.jar'), {
      'plugin.yml': 'name: FuturePlugin\nversion: 1.0\nmain: x.Y\napi-version: 26.1\n',
    });
    await makeJar(path.join(pluginsDir, 'nometa.jar'), { 'readme.txt': 'not a plugin' });
    const parsed = await parsePluginJar(path.join(pluginsDir, 'essentials.jar'));
    expect(parsed).toMatchObject({ name: 'EssentialsX', version: '2.22.1', apiVersion: '1.21', isPaperPlugin: false });
    const records = await scanPlugins(dir, { type: 'paper', mcVersion: '1.21.11' });
    expect(records).toHaveLength(3);
    const ess = records.find((r) => r.name === 'EssentialsX')!;
    expect(ess).toMatchObject({ compatible: true, enabled: true, apiVersion: '1.21' });
    const future = records.find((r) => r.name === 'FuturePlugin')!;
    expect(future.compatible).toBe(false);
    expect(future.issues.join(' ')).toContain('newer than this server');
    const nometa = records.find((r) => r.fileName === 'nometa.jar')!;
    expect(nometa.compatible).toBe(false);
    expect(nometa.issues.join(' ')).toContain('plugin.yml');
    const onFabric = await scanPlugins(dir, { type: 'fabric', mcVersion: '1.21.11' });
    expect(onFabric.find((r) => r.name === 'EssentialsX')!.issues.join(' ')).toContain('Paper or Purpur');
  });

  it('rejects a corrupt jar with a clear error', async () => {
    const bad = path.join(dir, 'bad.jar');
    await fs.writeFile(bad, 'this is definitely not a zip file');
    await expect(parseModJar(bad)).resolves.toMatchObject({ format: 'unknown' });
    await expect(parseModJar(bad)).resolves.toMatchObject({ issues: [expect.stringContaining('could not be read')] });
    expect(await readZipEntry(bad, 'fabric.mod.json')).toBeNull();
  });
});

describe('server import detection', () => {
  let root = '';
  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-detect-'));
  });
  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('detects Fabric fat jars, mods, world and settings without changing files', async () => {
    const dir = path.join(root, 'fabric-server');
    await makeJar(path.join(dir, 'server.jar'), {
      'install.properties': 'game-version=1.21.11\nfabric-loader-version=0.20.1\n',
      'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nMain-Class: net.fabricmc.loader.impl.launch.server.FabricServerLauncher\n',
    });
    await makeJar(path.join(dir, 'mods', 'sodium.jar'), { 'fabric.mod.json': JSON.stringify({ id: 'sodium', version: '1.0' }) });
    await makeJar(path.join(dir, 'mods', 'lithium.jar.disabled'), { 'fabric.mod.json': JSON.stringify({ id: 'lithium', version: '1.0' }) });
    await fs.mkdir(path.join(dir, 'world'), { recursive: true });
    await fs.writeFile(path.join(dir, 'world', 'level.dat'), 'world');
    await fs.writeFile(path.join(dir, 'server.properties'), 'level-name=world\nserver-port=25570\nmax-players=12\n');
    await fs.writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
    const before = await snapshotTree(dir);
    const det = await detectServer(dir);
    expect(det).toMatchObject({
      valid: true,
      type: 'fabric',
      mcVersion: '1.21.11',
      loaderVersion: '0.20.1',
      mods: 2,
      plugins: 0,
      world: 'world',
      port: 25570,
      maxPlayers: 12,
      eula: true,
      javaMajorRequired: 21,
      jarFile: 'server.jar',
    });
    expect(await snapshotTree(dir)).toEqual(before);
  });

  it('detects Paper and Purpur from Paperclip jars', async () => {
    const paper = path.join(root, 'paper-server');
    await makeJar(path.join(paper, 'server.jar'), {
      'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nMain-Class: io.papermc.paperclip.Main\n',
      'version.json': JSON.stringify({ id: '1.21.11', name: '1.21.11', java_version: 21 }),
    });
    await fs.writeFile(path.join(paper, 'server.properties'), 'server-port=25565\n');
    await fs.writeFile(path.join(paper, 'eula.txt'), 'eula=false\n');
    const detPaper = await detectServer(paper);
    expect(detPaper).toMatchObject({ valid: true, type: 'paper', mcVersion: '1.21.11', javaMajorRequired: 21, eula: false });
    expect(detPaper.notes.join(' ')).toContain('Minecraft 1.21.11');

    const purpur = path.join(root, 'purpur-1.21.11');
    await makeJar(path.join(purpur, 'server.jar'), {
      'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nMain-Class: io.papermc.paperclip.Main\n',
      'version.json': JSON.stringify({ id: '1.21.11', java_version: 21 }),
    });
    const detPurpur = await detectServer(purpur);
    expect(detPurpur).toMatchObject({ valid: true, type: 'purpur', mcVersion: '1.21.11' });
  });

  it('detects Vanilla jars, Forge and NeoForge libraries', async () => {
    const vanilla = path.join(root, 'vanilla');
    await makeJar(path.join(vanilla, 'server.jar'), {
      'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nMain-Class: net.minecraft.server.Main\n',
      'version.json': JSON.stringify({ id: '1.20.4', name: '1.20.4', java_version: 17 }),
    });
    const detVanilla = await detectServer(path.join(vanilla, 'server.jar'));
    expect(detVanilla).toMatchObject({ valid: true, type: 'vanilla', mcVersion: '1.20.4', javaMajorRequired: 17, dir: vanilla });

    const neo = path.join(root, 'neo');
    await fs.mkdir(path.join(neo, 'libraries', 'net', 'neoforged', 'neoforge', '21.4.161'), { recursive: true });
    await fs.writeFile(path.join(neo, 'libraries', 'net', 'neoforged', 'neoforge', '21.4.161', 'win_args.txt'), '');
    const detNeo = await detectServer(neo);
    expect(detNeo).toMatchObject({ type: 'neoforge', mcVersion: '1.21.4', loaderVersion: '21.4.161', javaMajorRequired: 17, valid: true });

    const forge = path.join(root, 'forge');
    await fs.mkdir(path.join(forge, 'libraries', 'net', 'minecraftforge', 'forge', '1.20.1-47.2.0'), { recursive: true });
    await fs.writeFile(path.join(forge, 'libraries', 'net', 'minecraftforge', 'forge', '1.20.1-47.2.0', 'win_args.txt'), '');
    const detForge = await detectServer(forge);
    expect(detForge).toMatchObject({ type: 'forge', mcVersion: '1.20.1', loaderVersion: '47.2.0', javaMajorRequired: 17, valid: true });
  });

  it('reports a clear result for missing or unknown folders', async () => {
    const missing = await detectServer(path.join(root, 'does-not-exist'));
    expect(missing.valid).toBe(false);
    expect(missing.notes[0]).toContain('does not exist');
    const empty = path.join(root, 'empty');
    await fs.mkdir(empty, { recursive: true });
    const det = await detectServer(empty);
    expect(det.valid).toBe(false);
    expect(det.type).toBeNull();
    expect(det.notes.join(' ')).toContain('server.properties');
  });
});

describe('version providers (offline, seeded metadata cache)', () => {
  const ctx: ProviderContext = { cache: new JsonCache(null) };

  beforeAll(async () => {
    const c = ctx.cache;
    await c.set(
      'vanilla:manifest',
      {
        latest: { release: '26.4.1', snapshot: '26.4.1' },
        versions: [
          { id: '26.4.1', type: 'release', url: 'https://example.invalid/26.4.1.json', time: '', releaseTime: '2026-12-01T00:00:00Z', sha1: '' },
          { id: '1.21.11', type: 'release', url: 'https://example.invalid/1.21.11.json', time: '', releaseTime: '2025-12-01T00:00:00Z', sha1: '' },
          { id: '25w01a', type: 'snapshot', url: 'https://example.invalid/s.json', time: '', releaseTime: '2025-01-01T00:00:00Z', sha1: '' },
        ],
      },
      TTL.hour,
    );
    await c.set('vanilla:meta:26.4.1', { id: '26.4.1', type: 'release', releaseTime: null, javaMajor: 25, serverUrl: 'https://example.invalid/server-26.4.1.jar', serverSha1: 'a'.repeat(40), serverSize: 1000 }, TTL.hour);
    await c.set('vanilla:meta:1.21.11', { id: '1.21.11', type: 'release', releaseTime: null, javaMajor: 21, serverUrl: 'https://example.invalid/server-1.21.11.jar', serverSha1: 'b'.repeat(40), serverSize: 1000 }, TTL.hour);
    await c.set('paper:project', { project: { id: 'paper', name: 'Paper' }, versions: { '1.21': ['1.21.11', '1.21.10'], '1.20': ['1.20.4'] } }, TTL.hour);
    await c.set(
      'paper:builds:1.21.11',
      [
        { id: 132, time: '', channel: 'ALPHA', downloads: { 'server:default': { name: 'paper-132.jar', checksums: { sha256: 'c'.repeat(64) }, size: 500, url: 'https://example.invalid/paper-132.jar' } } },
        { id: 133, time: '', channel: 'STABLE', downloads: { 'server:default': { name: 'paper-133.jar', checksums: { sha256: 'd'.repeat(64) }, size: 600, url: 'https://example.invalid/paper-133.jar' } } },
      ],
      TTL.hour,
    );
    await c.set('purpur:project', { versions: ['1.21.11', '1.21.4', '1.21.11-beta'] }, TTL.hour);
    await c.set('purpur:version:1.21.11', { builds: { latest: '2568', all: ['2567', '2568'] } }, TTL.hour);
    await c.set('purpur:build:1.21.11:2568', { build: '2568', md5: 'e'.repeat(32), result: 'SUCCESS' }, TTL.hour);
    await c.set('fabric:games', [{ version: '26.4.1', stable: true }, { version: '1.21.11', stable: true }, { version: '26.5-pre1', stable: false }], TTL.hour);
    await c.set('fabric:loaders:26.4.1', [{ loader: { version: '0.20.1', stable: true } }, { loader: { version: '0.19.0', stable: false } }], TTL.hour);
    await c.set('fabric:loaders:1.0.0', [], TTL.hour);
    await c.set('fabric:installers', [{ version: '2.0.1', stable: true }, { version: '3.0.0', stable: false }], TTL.hour);
    await c.set('forge:promos', { promos: { '26.4.1-latest': '68.0.1', '26.4.1-recommended': '68.0.1', '1.21.11-latest': '65.0.0', '1.12.2-latest': '14.23.5.2860' } }, TTL.hour);
    await c.set('neoforge:versions', ['21.11.1', '21.11.2-beta', '26.4.1.10', '26.4.1.11-beta', '21.0.167', '21.4.161'], TTL.hour);
  });

  it('vanilla lists release versions with the latest flagged', async () => {
    const versions = await listVersions('vanilla', ctx);
    expect(versions.map((v) => v.version)).toEqual(['26.4.1', '1.21.11']);
    expect(versions[0]!.latest).toBe(true);
    const resolved = await resolveVersion('vanilla', '26.4.1', ctx);
    expect(resolved).toMatchObject({ type: 'vanilla', mcVersion: '26.4.1', url: 'https://example.invalid/server-26.4.1.jar', checksumType: 'sha1', javaMajor: 25, installMethod: 'jar' });
    await expect(resolveVersion('vanilla', '1.2.3', ctx)).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
  });

  it('paper picks the newest stable build and resolves its jar', async () => {
    const versions = await listVersions('paper', ctx);
    expect(versions.map((v) => v.version)).toEqual(['1.21.11', '1.21.10', '1.20.4']);
    const resolved = await resolveVersion('paper', '1.21.11', ctx);
    expect(resolved).toMatchObject({
      type: 'paper',
      mcVersion: '1.21.11',
      build: '133',
      url: 'https://example.invalid/paper-133.jar',
      fileName: 'paper-133.jar',
      checksumType: 'sha256',
      checksum: 'd'.repeat(64),
      sizeBytes: 600,
      javaMajor: 21,
      installMethod: 'jar',
    });
    const pinned = await resolveVersion('paper', '1.21.11', ctx, { build: '132' });
    expect(pinned.build).toBe('132');
    await expect(resolveVersion('paper', '1.21.11', ctx, { build: '999' })).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
  });

  it('purpur resolves latest build with md5 checksum', async () => {
    const versions = await listVersions('purpur', ctx);
    expect(versions.map((v) => v.version)).toEqual(['1.21.11', '1.21.4']);
    const resolved = await resolveVersion('purpur', '1.21.11', ctx);
    expect(resolved).toMatchObject({
      type: 'purpur',
      build: '2568',
      url: 'https://api.purpurmc.org/v2/purpur/1.21.11/2568/download',
      checksumType: 'md5',
      checksum: 'e'.repeat(32),
      javaMajor: 21,
      installMethod: 'jar',
    });
  });

  it('fabric resolves a stable loader and installer fat jar URL', async () => {
    const versions = await listVersions('fabric', ctx);
    expect(versions.map((v) => v.version)).toEqual(['26.4.1', '1.21.11']);
    const resolved = await resolveVersion('fabric', '26.4.1', ctx);
    expect(resolved).toMatchObject({
      type: 'fabric',
      mcVersion: '26.4.1',
      loaderVersion: '0.20.1',
      installerVersion: '2.0.1',
      url: 'https://meta.fabricmc.net/v2/versions/loader/26.4.1/0.20.1/2.0.1/server/jar',
      checksumType: 'none',
      javaMajor: 25,
      installMethod: 'jar',
    });
    await expect(resolveVersion('fabric', '1.0.0', ctx)).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
    await expect(resolveVersion('fabric', '26.4.1', ctx, { loaderVersion: '9.9.9' })).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
  });

  it('forge lists only 1.17+ versions and builds installer URLs', async () => {
    const versions = await listVersions('forge', ctx);
    expect(versions.map((v) => v.version)).toEqual(['26.4.1', '1.21.11']);
    expect(versions[0]!.loaderVersion).toBe('68.0.1');
    const resolved = await resolveVersion('forge', '26.4.1', ctx);
    expect(resolved).toMatchObject({
      type: 'forge',
      loaderVersion: '68.0.1',
      url: 'https://maven.minecraftforge.net/net/minecraftforge/forge/26.4.1-68.0.1/forge-26.4.1-68.0.1-installer.jar',
      installMethod: 'installer',
      javaMajor: 25,
    });
    await expect(resolveVersion('forge', '1.12.2', ctx)).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
    await expect(resolveVersion('forge', '1.20.4', ctx)).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
  });

  it('neoforge maps loader versions to Minecraft versions', async () => {
    expect(neoforgePrefixForMc('1.21.11')).toBe('21.11.');
    expect(neoforgePrefixForMc('1.21')).toBe('21.0.');
    expect(neoforgePrefixForMc('26.4.1')).toBe('26.4.1.');
    expect(neoforgePrefixForMc('26.4')).toBe('26.4.0.');
    expect(mcVersionFromNeoForge('21.11.1')).toBe('1.21.11');
    expect(mcVersionFromNeoForge('21.4.161')).toBe('1.21.4');
    expect(mcVersionFromNeoForge('26.4.1.10')).toBe('26.4.1');
    expect(neoforgeVersionsForMc(['21.11.1', '21.11.2-beta', '21.4.161'], '1.21.11')).toEqual(['21.11.2-beta', '21.11.1']);
    // The seeded manifest has 1.21.11 (21.11.x) and 26.4.1 (26.4.1.x)
    const versions = await listVersions('neoforge', ctx);
    expect(versions.map((v) => `${v.version}@${v.loaderVersion}`)).toEqual(['26.4.1@26.4.1.10', '1.21.11@21.11.1']);
    const resolved = await resolveVersion('neoforge', '1.21.11', ctx);
    expect(resolved).toMatchObject({
      type: 'neoforge',
      loaderVersion: '21.11.1',
      url: 'https://maven.neoforged.net/releases/net/neoforged/neoforge/21.11.1/neoforge-21.11.1-installer.jar',
      installMethod: 'installer',
    });
  });
});

describe('installer helpers', () => {
  it('builds launch arguments without a shell and without duplicate memory flags', () => {
    const jarMeta = { schema: 1 as const, type: 'paper' as const, mcVersion: '1.21.11', loaderVersion: null, build: '133', installMethod: 'jar' as const, jarFile: 'server.jar', argsFile: null, installedAt: '' };
    const launch = buildLaunchCommand(jarMeta, { jvmArgs: ['-XX:+UseG1GC', '-Xmx99G', '-Dfile.encoding=UTF-8'], startupArgs: [], memoryMb: 2048 });
    expect(launch.usesJar).toBe(true);
    expect(launch.args).toEqual(['-Xms512M', '-Xmx2048M', '-XX:+UseG1GC', '-Dfile.encoding=UTF-8', '-jar', 'server.jar', 'nogui']);
    expect(launch.args.some((a) => a === '-Xmx99G')).toBe(false);
    const neoMeta = { schema: 1 as const, type: 'neoforge' as const, mcVersion: '1.21.4', loaderVersion: '21.4.161', build: null, installMethod: 'installer' as const, jarFile: null, argsFile: 'libraries/net/neoforged/neoforge/21.4.161/unix_args.txt', installedAt: '' };
    const neoLaunch = buildLaunchCommand(neoMeta, { jvmArgs: [], startupArgs: ['nogui'], memoryMb: 4096 });
    expect(neoLaunch).toMatchObject({ usesJar: false, args: ['-Xms512M', '-Xmx4096M', '@libraries/net/neoforged/neoforge/21.4.161/unix_args.txt', 'nogui'] });
    expect(() => buildLaunchCommand({ ...neoMeta, argsFile: null }, { jvmArgs: [], startupArgs: [], memoryMb: 1024 })).toThrowError(/launch file/i);
  });

  it('finds win_args.txt / unix_args.txt from NeoForge and Forge layouts', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-args-'));
    try {
      const neoPath = path.join(dir, 'libraries', 'net', 'neoforged', 'neoforge', '21.4.161');
      await fs.mkdir(neoPath, { recursive: true });
      await fs.writeFile(path.join(neoPath, 'win_args.txt'), '');
      await fs.writeFile(path.join(neoPath, 'unix_args.txt'), '');
      const foundNeo = await findArgsFile(dir, 'neoforge', '1.21.4', '21.4.161');
      expect(foundNeo).toMatch(/^libraries\/net\/neoforged\/neoforge\/21\.4\.161\/(win|unix)_args\.txt$/);
      const forgePath = path.join(dir, 'libraries', 'net', 'minecraftforge', 'forge', '1.20.1-47.2.0');
      await fs.mkdir(forgePath, { recursive: true });
      await fs.writeFile(path.join(forgePath, 'win_args.txt'), '');
      const foundForge = await findArgsFile(dir, 'forge', '1.20.1', '47.2.0');
      expect(foundForge).toMatch(/^libraries\/net\/minecraftforge\/forge\/1\.20\.1-47\.2\.0\/(win|unix)_args\.txt$/);
      expect(await findArgsFile(dir, 'neoforge', '1.21.4', '99.0.0')).toBeNull();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('live network integration (Minecraft APIs and installers)', () => {
  it('refuses insecure downloads and detects checksum mismatch', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-dl-'));
    try {
      await expect(downloadFile('http://example.com/server.jar', path.join(dir, 'a.jar'))).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
      if (!netEnabled) return;
      const target = path.join(dir, 'fabric.jar');
      try {
        await downloadFile('https://meta.fabricmc.net/v2/versions/loader/1.21.11/0.19.0/1.1.2/server/jar', target, { checksumType: 'sha256', checksum: '0'.repeat(64), timeoutMs: 60_000 });
        throw new Error('expected checksum mismatch');
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === 'UPSTREAM_ERROR' || code === 'DOWNLOAD_FAILED') {
          console.warn('Skipping live download test: network unavailable');
          return;
        }
        expect(code).toBe('CHECKSUM_MISMATCH');
      }
      // No partial file may remain after a failed checksum
      const leftovers = (await fs.readdir(dir)).filter((f) => f !== 'none');
      expect(leftovers.filter((f) => f.includes('.part-'))).toEqual([]);
      expect(leftovers.includes('fabric.jar')).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it('installs Fabric from the live metadata API and verifies the jar', async () => {
    if (!netEnabled) return;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-install-fabric-'));
    try {
      const stages: string[] = [];
      const result = await installServerSoftware({
        dir,
        type: 'fabric',
        mcVersion: '1.21.11',
        javaPath: 'java',
        onProgress: (p) => stages.push(p.stage),
      });
      expect(result.meta).toMatchObject({ type: 'fabric', mcVersion: '1.21.11', installMethod: 'jar', jarFile: 'server.jar' });
      expect(result.resolved.loaderVersion).toBeTruthy();
      const st = await fs.stat(path.join(dir, 'server.jar'));
      expect(st.size).toBeGreaterThan(20_000);
      expect(stages).toContain('resolve');
      expect(stages).toContain('download');
      expect(stages[stages.length - 1]).toBe('done');
      const props = await readZipEntry(path.join(dir, 'server.jar'), 'install.properties');
      expect(props?.toString('utf8') ?? '').toContain('game-version=1.21.11');
      const meta = JSON.parse(await fs.readFile(path.join(dir, '.noma', 'server.json'), 'utf8'));
      expect(meta.mcVersion).toBe('1.21.11');
      const detected = await detectServer(dir);
      expect(detected).toMatchObject({ type: 'fabric', mcVersion: '1.21.11', loaderVersion: result.resolved.loaderVersion, valid: true });
    } catch (e) {
      if ((e as { code?: string }).code === 'UPSTREAM_ERROR') {
        console.warn('Skipping live install test: network unavailable');
        return;
      }
      throw e;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('runs the Forge/NeoForge installer flow with a fake installer runner', async () => {
    if (!netEnabled) return;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-install-neo-'));
    try {
      const ctx = { cache: new JsonCache(null) };
      let loader = '';
      const runner = {
        async run(javaPath: string, args: string[], options: { cwd: string }) {
          expect(javaPath).toBe('fake-java');
          expect(args[0]).toBe('-jar');
          expect(args[1]).toMatch(/neoforge-.*-installer\.jar$/);
          expect(args[2]).toBe('--installServer');
          const base = await resolveVersion('neoforge', '1.21.11', ctx);
          loader = base.loaderVersion ?? '';
          const argsDir = path.join(options.cwd, 'libraries', 'net', 'neoforged', 'neoforge', loader);
          await fs.mkdir(argsDir, { recursive: true });
          await fs.writeFile(path.join(argsDir, 'win_args.txt'), '-p libraries/x.jar net.neoforged.Main\n');
          await fs.writeFile(path.join(argsDir, 'unix_args.txt'), '-p libraries/x.jar net.neoforged.Main\n');
          return { code: 0, output: 'Installer finished' };
        },
      };
      const result = await installServerSoftware({ dir, type: 'neoforge', mcVersion: '1.21.11', javaPath: 'fake-java', ctx, runner });
      expect(result.meta).toMatchObject({ type: 'neoforge', mcVersion: '1.21.11', installMethod: 'installer', argsFile: `libraries/net/neoforged/neoforge/${loader}/${process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt'}` });
      // The downloaded installer is removed after the installation
      const tmpLeft = await fs.readdir(path.join(dir, '.noma'));
      expect(tmpLeft.filter((f) => f.startsWith('installer-'))).toEqual([]);
      const detected = await detectServer(dir);
      expect(detected).toMatchObject({ type: 'neoforge', mcVersion: '1.21.11', loaderVersion: loader, valid: true });
    } catch (e) {
      if ((e as { code?: string }).code === 'UPSTREAM_ERROR') {
        console.warn('Skipping live installer test: network unavailable');
        return;
      }
      throw e;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('searches Modrinth for mods and plugins', async () => {
    if (!netEnabled) return;
    try {
      const mods = await searchModrinth({ query: 'sodium', kind: 'mod', serverType: 'fabric', mcVersion: '1.21.4', limit: 5 });
      expect(mods.length).toBeGreaterThan(0);
      expect(mods[0]!.projectId.length).toBeGreaterThan(0);
      expect(mods[0]!.title.toLowerCase()).toContain('sodium');
      const plugins = await searchModrinth({ query: 'essentials', kind: 'plugin', serverType: 'paper', mcVersion: '1.21.4', limit: 5 });
      expect(plugins.length).toBeGreaterThan(0);
      const check = await checkModrinthUpdates({ hashes: [], kind: 'mod', serverType: 'fabric', mcVersion: '1.21.4' });
      expect(check).toEqual({});
    } catch (e) {
      if ((e as { code?: string }).code === 'UPSTREAM_ERROR') {
        console.warn('Skipping live Modrinth test: network unavailable');
        return;
      }
      throw e;
    }
  }, 60_000);
});

export { _scanMods };
