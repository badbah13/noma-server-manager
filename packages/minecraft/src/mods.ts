import fs from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, versionSatisfies, type ModRecord, type ServerType } from '@noma/shared';
import { parse as parseToml } from 'smol-toml';
import { readZipEntries } from './jar';
import { hashFile } from './http';

export interface ContentScanContext {
  type: ServerType;
  mcVersion: string;
  loaderVersion?: string | null;
  javaMajor?: number | null;
}

export interface ParsedFabricMeta {
  schemaVersion?: number;
  id?: string;
  name?: string;
  version?: string;
  description?: string;
  authors?: Array<string | { name?: string }>;
  depends?: Record<string, string | string[] | undefined>;
  environment?: string;
}

interface ForgeToml {
  mods?: Array<{
    modId?: string;
    displayName?: string;
    version?: string;
    description?: string;
    authors?: string;
    license?: string;
  }>;
  dependencies?: Record<string, Array<{ modId?: string; mandatory?: boolean; versionRange?: string; type?: string }>>;
  dependency?: Array<{ modId?: string; mandatory?: boolean; versionRange?: string; type?: string }>;
  loaderVersion?: string;
}

export interface ParsedMod {
  format: 'fabric' | 'forge' | 'neoforge' | 'unknown';
  modId: string | null;
  name: string;
  version: string;
  description: string | null;
  authors: string[];
  fabric?: ParsedFabricMeta;
  toml?: ForgeToml;
  issues: string[];
}

function normalizeAuthors(input: unknown): string[] {
  if (!input) return [];
  if (typeof input === 'string') return [input];
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const a of input) {
    if (typeof a === 'string') out.push(a);
    else if (a && typeof a === 'object' && typeof (a as { name?: unknown }).name === 'string') out.push((a as { name: string }).name);
  }
  return out;
}

/** Reads mod metadata from a Fabric/Forge/NeoForge jar. Never executes anything. */
export async function parseModJar(filePath: string): Promise<ParsedMod> {
  const issues: string[] = [];
  let entries: Array<{ name: string; data: Buffer }> = [];
  try {
    entries = await readZipEntries(
      filePath,
      (n) => n === 'fabric.mod.json' || n === 'META-INF/mods.toml' || n === 'META-INF/neoforge.mods.toml' || n === 'META-INF/MANIFEST.MF',
      { maxEntries: 4 },
    );
  } catch (e) {
    issues.push(`The jar file could not be read: ${errorMessage(e)}`);
    return { format: 'unknown', modId: null, name: path.basename(filePath), version: 'Unknown', description: null, authors: [], issues };
  }
  const byName = new Map(entries.map((e) => [e.name, e.data.toString('utf8')]));
  const result: ParsedMod = {
    format: 'unknown',
    modId: null,
    name: path.basename(filePath).replace(/\.disabled$/, '').replace(/\.jar$/, ''),
    version: 'Unknown',
    description: null,
    authors: [],
    issues,
  };

  const fabricText = byName.get('fabric.mod.json');
  if (fabricText) {
    try {
      const json = JSON.parse(fabricText.replace(/^\uFEFF/, '')) as ParsedFabricMeta;
      result.format = 'fabric';
      result.fabric = json;
      result.modId = typeof json.id === 'string' ? json.id : null;
      result.name = typeof json.name === 'string' && json.name ? json.name : result.name;
      result.version = json.version !== undefined ? String(json.version) : 'Unknown';
      result.description = typeof json.description === 'string' ? json.description : null;
      result.authors = normalizeAuthors(json.authors) || normalizeAuthors((json as { contributors?: unknown }).contributors);
      return result;
    } catch (e) {
      issues.push(`fabric.mod.json is not valid JSON: ${errorMessage(e)}`);
    }
  }

  const neoText = byName.get('META-INF/neoforge.mods.toml');
  const forgeText = byName.get('META-INF/mods.toml');
  const tomlText = neoText ?? forgeText;
  if (tomlText) {
    try {
      const toml = parseToml(tomlText.replace(/^\uFEFF/, '')) as unknown as ForgeToml;
      result.format = neoText ? 'neoforge' : 'forge';
      result.toml = toml;
      const mod = Array.isArray(toml.mods) ? toml.mods[0] : undefined;
      result.modId = mod?.modId ?? null;
      result.name = mod?.displayName || mod?.modId || result.name;
      result.version = mod?.version !== undefined ? String(mod.version) : loaderVersionFromToml(toml);
      result.description = mod?.description ?? null;
      result.authors = mod?.authors ? [String(mod.authors)] : [];
      return result;
    } catch (e) {
      issues.push(`The mod metadata (mods.toml) could not be read: ${errorMessage(e)}`);
    }
  }

  // Manifest fallback
  const manifest = byName.get('META-INF/MANIFEST.MF');
  if (manifest) {
    const v = /Implementation-Version:\s*(\S+)/i.exec(manifest)?.[1];
    const title = /Implementation-Title:\s*(.+)/i.exec(manifest)?.[1];
    if (v) result.version = v;
    if (title) result.name = title.trim();
  }
  if (issues.length === 0) issues.push('No Fabric, Forge or NeoForge metadata was found in this jar.');
  return result;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function loaderVersionFromToml(toml: ForgeToml): string {
  const lv = toml.loaderVersion;
  return lv ? String(lv) : 'Unknown';
}

export function evaluateModCompatibility(parsed: ParsedMod, ctx: ContentScanContext): { compatible: boolean | null; issues: string[]; mcVersions: string[] } {
  const issues: string[] = [];
  let evaluable = false;
  const mcVersions: string[] = [];

  const check = (label: string, current: string, predicate: string | undefined) => {
    if (!predicate || predicate === '*') return;
    evaluable = true;
    const ok = versionSatisfies(current, predicate);
    if (ok === false) issues.push(`${label} ${predicate}, but this server has ${current}.`);
  };

  if (parsed.format === 'fabric') {
    if (ctx.type !== 'fabric') {
      issues.push('This is a Fabric mod, but the server does not run Fabric.');
    }
    const depends = parsed.fabric?.depends ?? {};
    const mcPred = depends.minecraft;
    if (mcPred !== undefined) {
      const pred = Array.isArray(mcPred) ? mcPred.join(' ') : String(mcPred);
      if (pred && pred !== '*') mcVersions.push(pred);
      check('Requires Minecraft', ctx.mcVersion, pred);
    }
    const loaderPred = depends.fabricloader;
    if (loaderPred !== undefined && ctx.loaderVersion) {
      const pred = Array.isArray(loaderPred) ? loaderPred.join(' ') : String(loaderPred);
      check('Requires Fabric loader', ctx.loaderVersion, pred);
    }
    const javaPred = depends.java;
    if (javaPred !== undefined && ctx.javaMajor) {
      const pred = Array.isArray(javaPred) ? javaPred.join(' ') : String(javaPred);
      check('Requires Java', String(ctx.javaMajor), pred);
    }
  } else if (parsed.format === 'forge' || parsed.format === 'neoforge') {
    if (parsed.format === 'forge' && ctx.type === 'neoforge') {
      issues.push('This is a Forge mod, but the server runs NeoForge.');
    }
    if (parsed.format === 'forge' && ctx.type === 'fabric') {
      issues.push('This is a Forge mod, but the server runs Fabric.');
    }
    if (parsed.format === 'neoforge' && ctx.type === 'forge') {
      issues.push('This is a NeoForge mod, but the server runs Forge.');
    }
    if (parsed.format === 'neoforge' && ctx.type === 'fabric') {
      issues.push('This is a NeoForge mod, but the server runs Fabric.');
    }
    const toml = parsed.toml ?? {};
    const deps = parsed.modId ? toml.dependencies?.[parsed.modId] ?? [] : [];
    for (const dep of deps) {
      if (!dep || typeof dep !== 'object') continue;
      const range = dep.versionRange;
      if (dep.modId === 'minecraft' && range) {
        const rangeStr = String(range);
        if (rangeStr !== '*' && rangeStr !== '') mcVersions.push(rangeStr);
        check('Requires Minecraft', ctx.mcVersion, rangeStr);
      } else if (dep.modId === 'forge' && range && ctx.type === 'forge' && ctx.loaderVersion) {
        check('Requires Forge', ctx.loaderVersion, String(range));
      } else if (dep.modId === 'neoforge' && range && ctx.type === 'neoforge' && ctx.loaderVersion) {
        check('Requires NeoForge', ctx.loaderVersion, String(range));
      }
    }
  } else {
    issues.push(...parsed.issues);
  }

  const compatible = issues.length > 0 ? false : evaluable ? true : null;
  return { compatible, issues, mcVersions };
}

export function modsDirFor(serverDir: string): string {
  return path.join(serverDir, 'mods');
}

/** Scans the mods folder and returns real metadata for each jar (enabled or disabled). */
export async function scanMods(serverDir: string, ctx: ContentScanContext): Promise<ModRecord[]> {
  const dir = modsDirFor(serverDir);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const records: ModRecord[] = [];
  for (const fileName of names) {
    const lower = fileName.toLowerCase();
    if (!lower.endsWith('.jar') && !lower.endsWith('.jar.disabled')) continue;
    const full = path.join(dir, fileName);
    let st;
    try {
      st = await fs.stat(full);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const enabled = lower.endsWith('.jar');
    const parsed = await parseModJar(full);
    const compat = evaluateModCompatibility(parsed, ctx);
    let sha512: string | null = null;
    try {
      sha512 = await hashFile(full, 'sha512');
    } catch {
      // ignore hash errors
    }
    records.push({
      fileName,
      name: parsed.name,
      version: parsed.version,
      modId: parsed.modId,
      mcVersions: compat.mcVersions,
      loaders: parsed.format === 'unknown' ? [] : [parsed.format],
      description: parsed.description,
      authors: parsed.authors,
      enabled,
      sizeBytes: st.size,
      modifiedAt: st.mtime.toISOString(),
      compatible: compat.compatible,
      issues: compat.issues,
      sha1: null,
      sha512,
      source: 'local',
      projectId: null,
    });
  }
  records.sort((a, b) => a.name.localeCompare(b.name));
  return records;
}
