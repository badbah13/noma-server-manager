import { NomaError, compareVersions, type ResolvedVersion, type VersionDescriptor } from '@noma/shared';
import { TTL } from '../cache';
import { fetchJson } from '../http';
import { javaMajorFor } from './vanilla';
import type { ProviderContext, ResolveOptions, VersionProvider } from './types';

const PROJECT_URL = 'https://fill.papermc.io/v3/projects/paper';

interface PaperProject {
  project: { id: string; name: string };
  versions: Record<string, string[]>;
}

interface PaperBuild {
  id: number;
  time: string;
  channel: string;
  downloads?: Record<string, { name?: string; checksums?: { sha256?: string }; size?: number; url?: string }>;
}

function isStableVersion(version: string): boolean {
  return /^\d+(?:\.\d+)*$/.test(version);
}

export async function listPaperVersions(ctx: ProviderContext): Promise<VersionDescriptor[]> {
  const project = await ctx.cache.wrap('paper:project', TTL.tenMinutes, () => fetchJson<PaperProject>(PROJECT_URL));
  const all = new Set<string>();
  for (const group of Object.values(project.versions ?? {})) {
    for (const v of group) {
      if (isStableVersion(v)) all.add(v);
    }
  }
  return Array.from(all)
    .sort((a, b) => compareVersions(b, a))
    .map((v) => ({ type: 'paper' as const, version: v }));
}

export async function resolvePaper(mcVersion: string, ctx: ProviderContext, opts: ResolveOptions = {}): Promise<ResolvedVersion> {
  const url = `${PROJECT_URL}/versions/${encodeURIComponent(mcVersion)}/builds`;
  let builds: PaperBuild[];
  try {
    builds = await ctx.cache.wrap(`paper:builds:${mcVersion}`, TTL.tenMinutes, () => fetchJson<PaperBuild[]>(url));
  } catch (e) {
    if (e instanceof NomaError && e.code === 'UPSTREAM_ERROR' && /HTTP 404/.test(e.details ?? '')) {
      throw new NomaError('VERSION_NOT_FOUND', `Paper is not available for Minecraft ${mcVersion}.`, {
        hint: 'Choose another Minecraft version. Paper supports only versions listed in the version picker.',
      });
    }
    throw e;
  }
  if (!Array.isArray(builds) || builds.length === 0) {
    throw new NomaError('VERSION_NOT_FOUND', `Paper has no builds for Minecraft ${mcVersion} yet.`, {
      hint: 'Choose another Minecraft version or another server software.',
    });
  }
  let candidates = builds.slice().sort((a, b) => b.id - a.id);
  let selected: PaperBuild | undefined;
  if (opts.build) {
    selected = candidates.find((b) => String(b.id) === String(opts.build));
    if (!selected) {
      throw new NomaError('VERSION_NOT_FOUND', `Paper build ${opts.build} was not found for Minecraft ${mcVersion}.`);
    }
  } else {
    const stable = candidates.filter((b) => b.channel === 'STABLE');
    selected = stable[0] ?? candidates[0];
  }
  if (!selected) {
    throw new NomaError('VERSION_NOT_FOUND', `Paper has no downloadable build for Minecraft ${mcVersion}.`);
  }
  const downloads = selected.downloads ?? {};
  const dl = downloads['server:default'] ?? Object.values(downloads)[0];
  if (!dl?.url) {
    throw new NomaError('DOWNLOAD_FAILED', `Paper build ${selected.id} does not have a server download.`);
  }
  return {
    type: 'paper',
    mcVersion,
    loaderVersion: null,
    build: String(selected.id),
    installerVersion: null,
    url: dl.url,
    fileName: dl.name ?? `paper-${mcVersion}-${selected.id}.jar`,
    checksumType: 'sha256',
    checksum: dl.checksums?.sha256 ?? null,
    sizeBytes: typeof dl.size === 'number' ? dl.size : null,
    javaMajor: await javaMajorFor(ctx, mcVersion),
    installMethod: 'jar',
  };
}

export const paperProvider: VersionProvider = {
  type: 'paper',
  listVersions: listPaperVersions,
  resolve: resolvePaper,
};
