import { NomaError, compareVersions, type ResolvedVersion, type VersionDescriptor } from '@noma/shared';
import { TTL } from '../cache';
import { fetchJson } from '../http';
import { javaMajorFor } from './vanilla';
import type { ProviderContext, ResolveOptions, VersionProvider } from './types';

const META = 'https://meta.fabricmc.net/v2';

interface FabricGameVersion {
  version: string;
  stable: boolean;
}

interface FabricLoaderEntry {
  loader: { version: string; stable: boolean; build?: number };
}

interface FabricInstallerEntry {
  version: string;
  stable: boolean;
}

export async function listFabricVersions(ctx: ProviderContext): Promise<VersionDescriptor[]> {
  const games = await ctx.cache.wrap('fabric:games', TTL.tenMinutes, () => fetchJson<FabricGameVersion[]>(`${META}/versions/game`));
  return games
    .filter((g) => g.stable && /^\d+(?:\.\d+)*$/.test(g.version))
    .map((g) => ({ type: 'fabric' as const, version: g.version }))
    .sort((a, b) => compareVersions(b.version, a.version));
}

async function latestInstallerVersion(ctx: ProviderContext): Promise<string> {
  const installers = await ctx.cache.wrap('fabric:installers', TTL.sixHours, () =>
    fetchJson<FabricInstallerEntry[]>(`${META}/versions/installer`),
  );
  const stable = installers.find((i) => i.stable) ?? installers[0];
  if (!stable) throw new NomaError('UPSTREAM_ERROR', 'The Fabric service did not list an installer version.');
  return stable.version;
}

export async function resolveFabric(mcVersion: string, ctx: ProviderContext, opts: ResolveOptions = {}): Promise<ResolvedVersion> {
  let loaders: FabricLoaderEntry[];
  try {
    loaders = await ctx.cache.wrap(`fabric:loaders:${mcVersion}`, TTL.sixHours, () =>
      fetchJson<FabricLoaderEntry[]>(`${META}/versions/loader/${encodeURIComponent(mcVersion)}`),
    );
  } catch {
    loaders = [];
  }
  if (!Array.isArray(loaders) || loaders.length === 0) {
    throw new NomaError('VERSION_NOT_FOUND', `Fabric does not support Minecraft ${mcVersion}.`, {
      hint: 'Choose another Minecraft version from the list.',
    });
  }
  let loaderVersion: string | undefined;
  if (opts.loaderVersion) {
    const wanted = loaders.find((l) => l.loader.version === opts.loaderVersion);
    if (!wanted) {
      throw new NomaError('VERSION_NOT_FOUND', `Fabric loader ${opts.loaderVersion} is not available for Minecraft ${mcVersion}.`);
    }
    loaderVersion = wanted.loader.version;
  } else {
    loaderVersion = (loaders.find((l) => l.loader.stable) ?? loaders[0])?.loader.version;
  }
  if (!loaderVersion) throw new NomaError('VERSION_NOT_FOUND', `Fabric has no loader for Minecraft ${mcVersion}.`);
  const installerVersion = await latestInstallerVersion(ctx);
  return {
    type: 'fabric',
    mcVersion,
    loaderVersion,
    build: null,
    installerVersion,
    url: `${META}/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/${encodeURIComponent(installerVersion)}/server/jar`,
    fileName: `fabric-server-${mcVersion}-${loaderVersion}.jar`,
    checksumType: 'none',
    checksum: null,
    sizeBytes: null,
    javaMajor: await javaMajorFor(ctx, mcVersion),
    installMethod: 'jar',
  };
}

export async function latestFabricLoader(ctx: ProviderContext, mcVersion: string): Promise<string | null> {
  try {
    const loaders = await ctx.cache.wrap(`fabric:loaders:${mcVersion}`, TTL.sixHours, () =>
      fetchJson<FabricLoaderEntry[]>(`${META}/versions/loader/${encodeURIComponent(mcVersion)}`),
    );
    return (loaders.find((l) => l.loader.stable) ?? loaders[0])?.loader.version ?? null;
  } catch {
    return null;
  }
}

export const fabricProvider: VersionProvider = {
  type: 'fabric',
  listVersions: listFabricVersions,
  resolve: resolveFabric,
};
