import { NomaError, compareVersions, type ResolvedVersion, type VersionDescriptor } from '@noma/shared';
import { TTL } from '../cache';
import { fetchJson } from '../http';
import { javaMajorFor } from './vanilla';
import type { ProviderContext, ResolveOptions, VersionProvider } from './types';

const BASE = 'https://api.purpurmc.org/v2/purpur';

interface PurpurProject {
  versions: string[];
}

interface PurpurVersion {
  builds: { latest: string | null; all: string[] };
}

interface PurpurBuild {
  build: string;
  md5?: string;
  result?: string;
}

export async function listPurpurVersions(ctx: ProviderContext): Promise<VersionDescriptor[]> {
  const project = await ctx.cache.wrap('purpur:project', TTL.tenMinutes, () => fetchJson<PurpurProject>(BASE));
  return (project.versions ?? [])
    .filter((v) => /^\d+(?:\.\d+)*$/.test(v))
    .sort((a, b) => compareVersions(b, a))
    .map((v) => ({ type: 'purpur' as const, version: v }));
}

export async function resolvePurpur(mcVersion: string, ctx: ProviderContext, opts: ResolveOptions = {}): Promise<ResolvedVersion> {
  let versionInfo: PurpurVersion;
  try {
    versionInfo = await ctx.cache.wrap(`purpur:version:${mcVersion}`, TTL.tenMinutes, () =>
      fetchJson<PurpurVersion>(`${BASE}/${encodeURIComponent(mcVersion)}`),
    );
  } catch (e) {
    if (e instanceof NomaError && e.code === 'UPSTREAM_ERROR' && /HTTP 404/.test(e.details ?? '')) {
      throw new NomaError('VERSION_NOT_FOUND', `Purpur is not available for Minecraft ${mcVersion}.`, {
        hint: 'Choose another Minecraft version from the list.',
      });
    }
    throw e;
  }
  const builds = versionInfo.builds?.all ?? [];
  if (builds.length === 0) {
    throw new NomaError('VERSION_NOT_FOUND', `Purpur has no builds for Minecraft ${mcVersion} yet.`);
  }
  let build: string | undefined;
  if (opts.build) {
    build = builds.find((b) => String(b) === String(opts.build));
    if (!build) throw new NomaError('VERSION_NOT_FOUND', `Purpur build ${opts.build} was not found for Minecraft ${mcVersion}.`);
  } else {
    build = versionInfo.builds.latest ?? builds[builds.length - 1];
  }
  const buildInfo = await ctx.cache.wrap(`purpur:build:${mcVersion}:${build}`, TTL.sixHours, () =>
    fetchJson<PurpurBuild>(`${BASE}/${encodeURIComponent(mcVersion)}/${encodeURIComponent(build!)}`),
  );
  return {
    type: 'purpur',
    mcVersion,
    loaderVersion: null,
    build: String(build),
    installerVersion: null,
    url: `${BASE}/${encodeURIComponent(mcVersion)}/${encodeURIComponent(build)}/download`,
    fileName: `purpur-${mcVersion}-${build}.jar`,
    checksumType: buildInfo.md5 ? 'md5' : 'none',
    checksum: buildInfo.md5 ?? null,
    sizeBytes: null,
    javaMajor: await javaMajorFor(ctx, mcVersion),
    installMethod: 'jar',
  };
}

export const purpurProvider: VersionProvider = {
  type: 'purpur',
  listVersions: listPurpurVersions,
  resolve: resolvePurpur,
};
