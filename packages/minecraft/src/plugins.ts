import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { apiVersionCompatible, errorMessage, type PluginRecord, type ServerType } from '@noma/shared';
import { readZipEntries } from './jar';
import { hashFile } from './http';

export interface PluginScanContext {
  type: ServerType;
  mcVersion: string;
}

interface PluginYaml {
  name?: string;
  version?: string | number;
  main?: string;
  description?: string;
  author?: string;
  authors?: string[];
  'api-version'?: string | number;
  depend?: string[];
  softdepend?: string[];
  load?: string;
  website?: string;
}

export interface ParsedPlugin {
  name: string;
  version: string;
  apiVersion: string | null;
  description: string | null;
  authors: string[];
  main: string | null;
  fileName: string;
  isPaperPlugin: boolean;
  depends: string[];
  softDepends: string[];
  issues: string[];
}

export async function parsePluginJar(filePath: string): Promise<ParsedPlugin> {
  const baseName = path.basename(filePath).replace(/\.disabled$/, '').replace(/\.jar$/, '');
  const issues: string[] = [];
  let entries: Array<{ name: string; data: Buffer }> = [];
  try {
    entries = await readZipEntries(
      filePath,
      (n) => n === 'plugin.yml' || n === 'paper-plugin.yml' || n === 'META-INF/MANIFEST.MF',
      { maxEntries: 3, maxEntryBytes: 1024 * 1024 },
    );
  } catch (e) {
    issues.push(`The plugin jar could not be read: ${errorMessage(e)}`);
    return { name: baseName, version: 'Unknown', apiVersion: null, description: null, authors: [], main: null, fileName: path.basename(filePath), isPaperPlugin: false, depends: [], softDepends: [], issues };
  }
  const byName = new Map(entries.map((e) => [e.name, e.data.toString('utf8')]));
  const paperText = byName.get('paper-plugin.yml');
  const ymlText = paperText ?? byName.get('plugin.yml');
  if (!ymlText) {
    issues.push('No plugin.yml was found in this jar. It may not be a Paper or Bukkit plugin.');
    return { name: baseName, version: 'Unknown', apiVersion: null, description: null, authors: [], main: null, fileName: path.basename(filePath), isPaperPlugin: false, depends: [], softDepends: [], issues };
  }
  try {
    const data = (parseYaml(ymlText) ?? {}) as PluginYaml;
    const api = data['api-version'] !== undefined && data['api-version'] !== null ? String(data['api-version']) : null;
    const authors: string[] = [];
    if (Array.isArray(data.authors)) authors.push(...data.authors.map(String));
    else if (typeof data.author === 'string') authors.push(...data.author.split(',').map((s) => s.trim()).filter(Boolean));
    return {
      name: typeof data.name === 'string' && data.name ? data.name : baseName,
      version: data.version !== undefined ? String(data.version) : 'Unknown',
      apiVersion: api,
      description: typeof data.description === 'string' ? data.description : null,
      authors,
      main: typeof data.main === 'string' ? data.main : null,
      fileName: path.basename(filePath),
      isPaperPlugin: Boolean(paperText),
      depends: Array.isArray(data.depend) ? data.depend.map(String) : [],
      softDepends: Array.isArray(data.softdepend) ? data.softdepend.map(String) : [],
      issues,
    };
  } catch (e) {
    issues.push(`plugin.yml could not be parsed: ${errorMessage(e)}`);
    return { name: baseName, version: 'Unknown', apiVersion: null, description: null, authors: [], main: null, fileName: path.basename(filePath), isPaperPlugin: Boolean(paperText), depends: [], softDepends: [], issues };
  }
}

export function evaluatePluginCompatibility(parsed: ParsedPlugin, ctx: PluginScanContext): { compatible: boolean | null; issues: string[]; mcVersions: string[] } {
  const issues: string[] = [];
  if (ctx.type !== 'paper' && ctx.type !== 'purpur') {
    issues.push('Plugins need a Paper or Purpur server. This server runs a different server software.');
    return { compatible: false, issues, mcVersions: parsed.apiVersion ? [parsed.apiVersion] : [] };
  }
  if (!parsed.apiVersion) {
    if (parsed.issues.length > 0) {
      return { compatible: false, issues: [...issues, ...parsed.issues], mcVersions: [] };
    }
    // Legacy Bukkit plugins have no api-version. They often work, but compatibility is unknown.
    return { compatible: null, issues, mcVersions: [] };
  }
  const mcVersions = [parsed.apiVersion];
  if (!/^\d+(\.\d+)?$/.test(parsed.apiVersion)) {
    return { compatible: null, issues, mcVersions };
  }
  if (!apiVersionCompatible(parsed.apiVersion, ctx.mcVersion)) {
    issues.push(`This plugin targets API version ${parsed.apiVersion}, which is newer than this server (Minecraft ${ctx.mcVersion}).`);
    return { compatible: false, issues, mcVersions };
  }
  return { compatible: issues.length ? false : true, issues, mcVersions };
}

export function pluginsDirFor(serverDir: string): string {
  return path.join(serverDir, 'plugins');
}

export async function scanPlugins(serverDir: string, ctx: PluginScanContext): Promise<PluginRecord[]> {
  const dir = pluginsDirFor(serverDir);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const records: PluginRecord[] = [];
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
    const parsed = await parsePluginJar(full);
    const compat = evaluatePluginCompatibility(parsed, ctx);
    let sha512: string | null = null;
    try {
      sha512 = await hashFile(full, 'sha512');
    } catch {
      // ignore
    }
    records.push({
      fileName,
      name: parsed.name,
      version: parsed.version,
      apiVersion: parsed.apiVersion,
      description: parsed.description,
      authors: parsed.authors,
      mcVersions: compat.mcVersions,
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
