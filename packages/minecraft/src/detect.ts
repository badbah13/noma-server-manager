import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SERVER_TYPES,
  type ImportDetection,
  type NomaMeta,
  type ServerType,
} from '@noma/shared';
import { requiredJavaMajorFor } from '@noma/java';
import { readMeta } from './installer';
import { parsePropertiesText, isEulaAcceptedText } from './properties';
import { readZipEntries } from './jar';
import { mcVersionFromNeoForge } from './versions/neoforge';

async function readTextOrNull(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function listSubdirs(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

interface ServerJarInfo {
  type: ServerType | null;
  mcVersion: string | null;
  loaderVersion: string | null;
  javaMajor: number | null;
  notes: string[];
}

/** Reads only small metadata entries from a server jar (version.json, install.properties, MANIFEST). */
export async function inspectServerJar(jarPath: string): Promise<ServerJarInfo> {
  const info: ServerJarInfo = { type: null, mcVersion: null, loaderVersion: null, javaMajor: null, notes: [] };
  let entries: Array<{ name: string; data: Buffer }> = [];
  try {
    entries = await readZipEntries(
      jarPath,
      (n) => n === 'version.json' || n === 'install.properties' || n === 'META-INF/MANIFEST.MF' || n === 'META-INF/main-class',
      { maxEntries: 4, maxEntryBytes: 256 * 1024 },
    );
  } catch {
    return info;
  }
  const byName = new Map(entries.map((e) => [e.name, e.data.toString('utf8')]));
  const manifest = byName.get('META-INF/MANIFEST.MF') ?? '';
  const mainClass = byName.get('META-INF/main-class') ?? /Main-Class:\s*([^\r\n]+)/i.exec(manifest)?.[1] ?? '';

  const installProps = byName.get('install.properties');
  if (installProps) {
    const props = parsePropertiesText(installProps).values;
    if (props['game-version']) {
      info.mcVersion = props['game-version'];
      info.type = 'fabric';
      info.loaderVersion = props['fabric-loader-version'] ?? null;
      return info;
    }
  }

  if (/io\.papermc\.paperclip\.Main|org\.bukkit\.craftbukkit\.Main/i.test(mainClass) || /paperclip/i.test(manifest)) {
    // Paper or Purpur - both use the Paperclip bootstrap. The file name and version.json tell them apart.
    info.type = 'paper';
  } else if (/net\.minecraft\.server\.Main|net\.minecraft\.server\.MinecraftServer/i.test(manifest)) {
    info.type = 'vanilla';
  }

  const versionJson = byName.get('version.json');
  if (versionJson) {
    try {
      const json = JSON.parse(versionJson) as { id?: string; name?: string; java_version?: number };
      const rawId = json.id ?? json.name ?? '';
      const mc = /^(\d+(?:\.\d+)+)/.exec(String(rawId))?.[1] ?? null;
      if (mc) info.mcVersion = mc;
      if (typeof json.java_version === 'number') info.javaMajor = json.java_version;
    } catch {
      info.notes.push('version.json in the server jar could not be parsed.');
    }
  }
  return info;
}

function lowerTypeFromName(name: string): ServerType | null {
  if (/purpur/i.test(name)) return 'purpur';
  if (/paper/i.test(name)) return 'paper';
  if (/neoforge/i.test(name)) return 'neoforge';
  if (/forge/i.test(name)) return 'forge';
  if (/fabric/i.test(name)) return 'fabric';
  if (/vanilla|minecraft_server|server/i.test(name)) return 'vanilla';
  return null;
}

/** Reads the launch metadata Noma keeps in .noma/server.json. */
export async function readServerMeta(dir: string): Promise<NomaMeta | null> {
  return readMeta(dir);
}

/**
 * Inspects an existing server folder (or a server jar) WITHOUT changing anything.
 * Detection order: Noma metadata -> Forge/NeoForge libraries -> server jar metadata -> file names.
 */
export async function detectServer(inputPath: string): Promise<ImportDetection> {
  const notes: string[] = [];
  let target = path.resolve(inputPath);
  let stat;
  try {
    stat = await fs.stat(target);
  } catch {
    return {
      path: target,
      dir: target,
      valid: false,
      type: null,
      mcVersion: null,
      loaderVersion: null,
      mods: 0,
      plugins: 0,
      world: null,
      port: 25565,
      maxPlayers: null,
      eula: false,
      javaMajorRequired: null,
      jarFile: null,
      notes: ['The selected folder or file does not exist.'],
    };
  }
  let explicitJar: string | null = null;
  if (stat.isFile()) {
    explicitJar = target;
    target = path.dirname(target);
    notes.push(`Inspecting the server jar ${path.basename(explicitJar)} in its folder.`);
  }

  const result: ImportDetection = {
    path: path.resolve(inputPath),
    dir: target,
    valid: false,
    type: null,
    mcVersion: null,
    loaderVersion: null,
    mods: 0,
    plugins: 0,
    world: null,
    port: 25565,
    maxPlayers: null,
    eula: false,
    javaMajorRequired: null,
    jarFile: explicitJar ? path.basename(explicitJar) : null,
    notes,
  };

  // server.properties
  const propsText = await readTextOrNull(path.join(target, 'server.properties'));
  if (propsText) {
    const props = parsePropertiesText(propsText);
    if (props.values['level-name']) result.world = props.values['level-name']!;
    const port = Number(props.values['server-port']);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) result.port = port;
    const maxPlayers = Number(props.values['max-players']);
    if (Number.isInteger(maxPlayers) && maxPlayers > 0) result.maxPlayers = maxPlayers;
  } else {
    notes.push('server.properties was not found. Default settings are assumed.');
  }
  const eulaText = await readTextOrNull(path.join(target, 'eula.txt'));
  result.eula = eulaText !== null && isEulaAcceptedText(eulaText);
  if (eulaText === null) notes.push('eula.txt was not found. You must accept the Minecraft EULA before starting.');

  result.mods = await countContent(path.join(target, 'mods'));
  result.plugins = await countContent(path.join(target, 'plugins'));

  // 1. Noma metadata
  const meta = await readMeta(target);
  if (meta) {
    result.type = SERVER_TYPES.includes(meta.type) ? meta.type : null;
    result.mcVersion = meta.mcVersion;
    result.loaderVersion = meta.loaderVersion;
    notes.push('Found Noma metadata: type and version come from the previous installation.');
  }

  // 2. Forge / NeoForge libraries
  if (!result.type) {
    const neoDirs = await listSubdirs(path.join(target, 'libraries', 'net', 'neoforged', 'neoforge'));
    if (neoDirs.length > 0) {
      result.type = 'neoforge';
      result.loaderVersion = result.loaderVersion ?? neoDirs[neoDirs.length - 1]!;
      result.mcVersion = result.mcVersion ?? mcVersionFromNeoForge(result.loaderVersion);
      notes.push('Detected NeoForge from the libraries folder.');
    } else {
      const forgeDirs = await listSubdirs(path.join(target, 'libraries', 'net', 'minecraftforge', 'forge'));
      const match = forgeDirs
        .map((d) => /^(\d[\w.-]*?)-(\d+\.\d+\.\d+.*)$/.exec(d))
        .filter((m): m is RegExpExecArray => m !== null)
        .pop();
      if (match) {
        result.type = 'forge';
        result.mcVersion = result.mcVersion ?? match[1]!;
        result.loaderVersion = result.loaderVersion ?? match[2]!;
        notes.push('Detected Forge from the libraries folder.');
      }
    }
    if (!result.mcVersion) {
      const fabricDirs = await listSubdirs(path.join(target, 'libraries', 'net', 'fabricmc', 'fabric-loader'));
      if (fabricDirs.length > 0) {
        result.type = result.type ?? 'fabric';
        result.loaderVersion = result.loaderVersion ?? fabricDirs[fabricDirs.length - 1]!;
        notes.push('Detected Fabric loader from the libraries folder.');
      }
    }
  }

  // 3. Server jar metadata
  const jarCandidates: string[] = [];
  if (explicitJar && path.dirname(explicitJar) === target) jarCandidates.push(explicitJar);
  const serverJar = path.join(target, 'server.jar');
  if (await exists(serverJar)) jarCandidates.push(serverJar);
  for (const candidate of jarCandidates) {
    if (!result.jarFile) result.jarFile = path.relative(target, candidate).split(path.sep).join('/');
    const info = await inspectServerJar(candidate);
    notes.push(...info.notes);
    const nameType = lowerTypeFromName(path.basename(candidate));
    if (!result.type) {
      result.type = info.type ?? null;
      if (result.type === 'paper' && nameType === 'purpur') result.type = 'purpur';
      if (info.type === 'paper' && /purpur/i.test(target)) result.type = 'purpur';
    }
    if (!result.mcVersion && info.mcVersion) {
      result.mcVersion = info.mcVersion;
      notes.push(`Read Minecraft ${info.mcVersion} from ${path.basename(candidate)} metadata.`);
    }
    if (!result.loaderVersion && info.loaderVersion) result.loaderVersion = info.loaderVersion;
    if (result.javaMajorRequired === null && info.javaMajor) result.javaMajorRequired = info.javaMajor;
    if (result.type) break;
  }

  // 4. Purpur/Paper from the folder name only when the jar is not conclusive
  if (!result.type) {
    const typeFromDir = lowerTypeFromName(path.basename(target));
    if (typeFromDir) {
      result.type = typeFromDir;
      notes.push('The server software is a guess based on the folder name.');
    }
  }
  if (result.type === 'paper' && result.javaMajorRequired === null) {
    // Check whether the folder name suggests Purpur (Paperclip is shared by both).
    if (/purpur/i.test(path.basename(target))) result.type = 'purpur';
  }

  if (!result.world) {
    if (await exists(path.join(target, 'world', 'level.dat'))) result.world = 'world';
  } else if (!(await exists(path.join(target, result.world, 'level.dat'))) && !(await exists(path.join(target, result.world)))) {
    notes.push(`The world folder "${result.world}" was not found. It will be created when the server starts.`);
  }

  if (result.javaMajorRequired === null) {
    result.javaMajorRequired = result.mcVersion ? requiredJavaMajorFor(result.mcVersion) : null;
  }

  result.valid = Boolean(result.type && result.mcVersion && (await exists(path.join(target, 'server.jar')) || result.loaderVersion !== null));
  if (!result.type || !result.mcVersion) {
    notes.push('The server software or Minecraft version could not be detected. You can still import the folder and set them manually.');
  }
  return result;
}

async function countContent(dir: string): Promise<number> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return 0;
  }
  return names.filter((n) => /\.jar(\.disabled)?$/i.test(n)).length;
}

/** Detects only the server software and version for a quick summary. */
export async function quickDetect(dir: string): Promise<{ type: ServerType | null; mcVersion: string | null; loaderVersion: string | null }> {
  const d = await detectServer(dir);
  return { type: d.type, mcVersion: d.mcVersion, loaderVersion: d.loaderVersion };
}
