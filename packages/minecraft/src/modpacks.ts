import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { NomaError, type ServerType } from '@noma/shared';
import { fetchJson } from './http';
import { downloadFile } from './http';
import { extractZipToDirectory } from '@noma/backups';
import yazl from 'yazl';
import yauzl from 'yauzl';

const API = 'https://api.modrinth.com/v2';

export interface ModpackSearchResult {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl: string | null;
  downloads: number;
  author: string;
}

interface RawSearchHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string | null;
  downloads: number;
  author: string;
  project_type: string;
}

interface RawSearch { hits: RawSearchHit[] }

interface ModpackIndexFile {
  path: string;
  hashes: { sha1?: string; sha512?: string };
  env?: { client?: string; server?: string };
  downloads: string[];
  fileSize: number;
}

interface ModpackIndex {
  formatVersion: number;
  game: string;
  versionId: string;
  name: string;
  summary?: string;
  dependencies: Record<string, string>;
  files: ModpackIndexFile[];
}

export async function searchModpacks(query: string, limit = 20): Promise<ModpackSearchResult[]> {
  const params = new URLSearchParams({ query: query.slice(0, 100), facets: JSON.stringify([['project_type:modpack']]), limit: String(Math.min(Math.max(limit, 1), 40)), index: 'relevance' });
  const res = await fetchJson<RawSearch>(`${API}/search?${params.toString()}`);
  return (res.hits ?? []).map((h) => ({ projectId: h.project_id, slug: h.slug, title: h.title, description: h.description, iconUrl: h.icon_url, downloads: h.downloads, author: h.author }));
}

export async function getModpackVersions(projectId: string): Promise<Array<{ versionId: string; name: string; versionNumber: string; gameVersions: string[]; loaders: string[]; downloadUrl: string; sha512: string | null; fileName: string }>> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) throw new NomaError('INVALID_INPUT', 'That project id is not valid.');
  const raw = await fetchJson<any[]>(`${API}/project/${encodeURIComponent(projectId)}/version`);
  const out: any[] = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const files = v.files ?? [];
    const primary = files.find((f: any) => f.primary) ?? files[0];
    if (!primary?.url) continue;
    out.push({ versionId: v.id, name: v.name, versionNumber: v.version_number, gameVersions: v.game_versions ?? [], loaders: v.loaders ?? [], downloadUrl: primary.url, sha512: primary.hashes?.sha512 ?? null, fileName: primary.filename });
  }
  return out;
}

export async function installModpack(serverDir: string, downloadUrl: string, expectedSha512: string | null, onProgress?: (msg: string) => void): Promise<{ installed: boolean; message: string }> {
  const tmp = path.join(serverDir, `.noma-modpack-${Date.now()}.mrpack`);
  await downloadFile(downloadUrl, tmp, { checksumType: expectedSha512 ? 'sha512' : 'none', checksum: expectedSha512, maxBytes: 2 * 1024 * 1024 * 1024 });
  const extractDir = path.join(serverDir, `.noma-modpack-extract-${Date.now()}`);
  await fs.mkdir(extractDir, { recursive: true });
  try {
    await extractZipToDirectory(tmp, extractDir);
    const indexRaw = await fs.readFile(path.join(extractDir, 'modrinth.index.json'), 'utf8');
    const index = JSON.parse(indexRaw) as ModpackIndex;
    const mcVersion = index.dependencies?.minecraft;
    const loader = index.dependencies?.['fabric-loader'] || index.dependencies?.forge || index.dependencies?.['neoforge'];
    // Download each file
    let count = 0;
    for (const f of index.files ?? []) {
      if (f.env?.server === 'unsupported') continue;
      const dest = path.join(serverDir, f.path);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const url = f.downloads?.[0];
      if (!url) continue;
      onProgress?.(`Downloading ${f.path}...`);
      await downloadFile(url, dest, { checksumType: f.hashes?.sha512 ? 'sha512' : f.hashes?.sha1 ? 'sha1' : 'none', checksum: f.hashes?.sha512 ?? f.hashes?.sha1 ?? null, maxBytes: 500 * 1024 * 1024 });
      count++;
    }
    // Extract overrides folder
    const overrides = path.join(extractDir, 'overrides');
    const st = await fs.stat(overrides).catch(() => null);
    if (st?.isDirectory()) {
      await fs.cp(overrides, serverDir, { recursive: true, force: true });
    }
    const serverOverrides = path.join(extractDir, 'server-overrides');
    const st2 = await fs.stat(serverOverrides).catch(() => null);
    if (st2?.isDirectory()) {
      await fs.cp(serverOverrides, serverDir, { recursive: true, force: true });
    }
    return { installed: true, message: `Modpack installed: ${count} files downloaded.` };
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    await fs.rm(extractDir, { recursive: true, force: true }).catch(() => undefined);
  }
}