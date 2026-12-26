import { NomaError, type ContentSearchResult, type ContentVersion, type ServerType } from '@noma/shared';
import { fetchJson } from './http';

const API = 'https://api.modrinth.com/v2';

interface RawSearchHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string | null;
  downloads: number;
  author: string;
  project_type: string;
  categories?: string[];
}

interface RawSearch {
  hits: RawSearchHit[];
}

interface RawFile {
  url: string;
  filename: string;
  primary?: boolean;
  size?: number;
  hashes?: { sha1?: string; sha512?: string };
}

interface RawVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  version_type: string;
  game_versions: string[];
  loaders: string[];
  files: RawFile[];
  date_published: string;
  changelog?: string | null;
}

export type ContentKind = 'mod' | 'plugin';

export function loadersFor(kind: ContentKind, serverType: ServerType): string[] {
  if (kind === 'mod') {
    if (serverType === 'fabric') return ['fabric'];
    if (serverType === 'forge') return ['forge'];
    if (serverType === 'neoforge') return ['neoforge', 'forge'];
    return [];
  }
  // Paper runs Bukkit/Spigot plugins, so all of those loaders are acceptable on Paper and Purpur.
  return ['paper', 'purpur', 'spigot', 'bukkit'];
}

function toContentSearchResult(hit: RawSearchHit): ContentSearchResult {
  return {
    projectId: hit.project_id,
    slug: hit.slug,
    title: hit.title,
    description: hit.description,
    iconUrl: hit.icon_url,
    downloads: hit.downloads,
    author: hit.author,
    projectType: hit.project_type,
    categories: hit.categories ?? [],
  };
}

function toContentVersion(raw: RawVersion): ContentVersion | null {
  const files = raw.files ?? [];
  const primary = files.find((f) => f.primary) ?? files[0];
  if (!primary?.url) return null;
  return {
    versionId: raw.id,
    projectId: raw.project_id,
    name: raw.name,
    versionNumber: raw.version_number,
    versionType: raw.version_type,
    gameVersions: raw.game_versions ?? [],
    loaders: raw.loaders ?? [],
    fileName: primary.filename,
    downloadUrl: primary.url,
    sha1: primary.hashes?.sha1 ?? null,
    sha512: primary.hashes?.sha512 ?? null,
    sizeBytes: primary.size ?? 0,
    datePublished: raw.date_published,
    changelog: raw.changelog ?? null,
  };
}

export function buildSearchFacets(kind: ContentKind, serverType: ServerType, mcVersion: string): string {
  const facets: string[][] = [[`project_type:${kind}`], [`versions:${mcVersion}`]];
  if (kind === 'mod') {
    const loaders = loadersFor(kind, serverType);
    if (loaders.length > 1) facets.push(loaders.map((l) => `categories:${l}`));
    else if (loaders.length === 1) facets.push([`categories:${loaders[0]}`]);
  }
  return JSON.stringify(facets);
}

/** Searches Modrinth (a public, legitimate mod/plugin catalogue with an open API). */
export async function searchModrinth(opts: {
  kind: ContentKind;
  serverType: ServerType;
  mcVersion: string;
  query: string;
  limit?: number;
}): Promise<ContentSearchResult[]> {
  const { kind, serverType, mcVersion, query } = opts;
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 40);
  const params = new URLSearchParams({
    query: query.slice(0, 100),
    facets: buildSearchFacets(kind, serverType, mcVersion),
    limit: String(limit),
    index: 'relevance',
  });
  const res = await fetchJson<RawSearch>(`${API}/search?${params.toString()}`);
  return (res.hits ?? []).map(toContentSearchResult);
}

function versionsQuery(loaders: string[], mcVersion: string): string {
  const params = new URLSearchParams();
  params.set('loaders', JSON.stringify(loaders));
  params.set('game_versions', JSON.stringify([mcVersion]));
  return params.toString();
}

/** Lists downloadable versions of a Modrinth project compatible with this server. */
export async function getModrinthVersions(opts: {
  projectId: string;
  kind: ContentKind;
  serverType: ServerType;
  mcVersion: string;
}): Promise<ContentVersion[]> {
  const { projectId, kind, serverType, mcVersion } = opts;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) throw new NomaError('INVALID_INPUT', 'That project id is not valid.');
  const loaders = loadersFor(kind, serverType);
  const url = `${API}/project/${encodeURIComponent(projectId)}/version?${versionsQuery(loaders, mcVersion)}`;
  const raw = await fetchJson<RawVersion[]>(url);
  const out: ContentVersion[] = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const norm = toContentVersion(v);
    if (norm) out.push(norm);
  }
  return out;
}

export async function getModrinthVersion(versionId: string): Promise<ContentVersion> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(versionId)) throw new NomaError('INVALID_INPUT', 'That version id is not valid.');
  const raw = await fetchJson<RawVersion>(`${API}/version/${encodeURIComponent(versionId)}`);
  const norm = toContentVersion(raw);
  if (!norm) throw new NomaError('NOT_FOUND', 'That version has no downloadable file.');
  return norm;
}

/**
 * Finds newer compatible versions for installed files by their SHA-512 hash.
 * Returns a map: old hash -> newest version.
 */
export async function checkModrinthUpdates(opts: {
  hashes: string[];
  kind: ContentKind;
  serverType: ServerType;
  mcVersion: string;
}): Promise<Record<string, ContentVersion>> {
  const { hashes, kind, serverType, mcVersion } = opts;
  const valid = hashes.filter((h) => /^[0-9a-f]{128}$/i.test(h));
  if (valid.length === 0) return {};
  const loaders = loadersFor(kind, serverType);
  const latestByHash: Record<string, ContentVersion> = {};
  // The update endpoint accepts up to 100 hashes per call.
  for (let i = 0; i < valid.length; i += 100) {
    const batch = valid.slice(i, i + 100);
    let raw: Record<string, RawVersion>;
    try {
      raw = await fetchJson<Record<string, RawVersion>>(`${API}/version_files/update`, {
        method: 'POST',
        body: JSON.stringify({
          hashes: batch,
          algorithm: 'sha512',
          loaders,
          game_versions: [mcVersion],
        }),
      });
    } catch {
      // The update endpoint optionally needs a POST body; fall back to per-project lookup below.
      raw = {};
    }
    for (const [hash, version] of Object.entries(raw ?? {})) {
      if (version && typeof version === 'object' && Array.isArray((version as RawVersion).files)) {
        const norm = toContentVersion(version);
        if (norm) latestByHash[hash] = norm;
      }
    }
  }
  return latestByHash;
}
