import { NomaError, compareVersions, type ResolvedVersion, type VersionDescriptor } from '@noma/shared';
import { requiredJavaMajorFor } from '@noma/java';
import { TTL } from '../cache';
import { fetchJson } from '../http';
import { requiredJavaMajorForMc } from './java-map';
import type { ProviderContext, ResolveOptions, VersionProvider } from './types';

export const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

export interface VanillaManifest {
  latest: { release: string; snapshot: string };
  versions: Array<{
    id: string;
    type: string;
    url: string;
    time: string;
    releaseTime: string;
    sha1: string;
  }>;
}

export interface VanillaVersionMeta {
  id: string;
  type: string;
  releaseTime: string | null;
  javaMajor: number | null;
  serverUrl: string | null;
  serverSha1: string | null;
  serverSize: number | null;
}

interface RawVersionJson {
  id?: string;
  type?: string;
  releaseTime?: string;
  javaVersion?: { majorVersion?: number };
  downloads?: { server?: { sha1?: string; size?: number; url?: string } };
}

export async function getManifest(ctx: ProviderContext): Promise<VanillaManifest> {
  return ctx.cache.wrap('vanilla:manifest', TTL.tenMinutes, () => fetchJson<VanillaManifest>(MANIFEST_URL));
}

export async function getVanillaMeta(ctx: ProviderContext, mcVersion: string): Promise<VanillaVersionMeta | null> {
  return ctx.cache.wrap(`vanilla:meta:${mcVersion}`, TTL.sixHours, async () => {
    const manifest = await getManifest(ctx);
    const entry = manifest.versions.find((v) => v.id === mcVersion);
    if (!entry) return null;
    const json = await fetchJson<RawVersionJson>(entry.url);
    const server = json.downloads?.server;
    return {
      id: entry.id,
      type: entry.type,
      releaseTime: entry.releaseTime ?? null,
      javaMajor: typeof json.javaVersion?.majorVersion === 'number' ? json.javaVersion.majorVersion : null,
      serverUrl: server?.url ?? null,
      serverSha1: server?.sha1 ?? null,
      serverSize: typeof server?.size === 'number' ? server.size : null,
    };
  }) as Promise<VanillaVersionMeta | null>;
}

/** Uses Mojang's own metadata when possible, otherwise the compatibility table. */
export async function javaMajorFor(ctx: ProviderContext, mcVersion: string): Promise<number> {
  try {
    const meta = await getVanillaMeta(ctx, mcVersion);
    if (meta?.javaMajor) return meta.javaMajor;
  } catch {
    // Offline or unknown version: fall back to the built-in compatibility table.
  }
  return requiredJavaMajorForMc(mcVersion);
}

export async function listVanillaVersions(ctx: ProviderContext): Promise<VersionDescriptor[]> {
  const manifest = await getManifest(ctx);
  return manifest.versions
    .filter((v) => v.type === 'release')
    .map((v) => ({
      type: 'vanilla' as const,
      version: v.id,
      releaseTime: v.releaseTime,
      latest: v.id === manifest.latest.release,
    }));
}

export async function resolveVanilla(mcVersion: string, ctx: ProviderContext, _opts?: ResolveOptions): Promise<ResolvedVersion> {
  const meta = await getVanillaMeta(ctx, mcVersion);
  if (!meta) {
    throw Object.assign(new NomaError('VERSION_NOT_FOUND', `Minecraft ${mcVersion} was not found in Mojang's version list.`, {
      hint: 'Choose a version from the list.',
    }), {});
  }
  if (!meta.serverUrl) {
    throw new NomaError('VERSION_NOT_FOUND', `Mojang does not offer a server download for Minecraft ${mcVersion}.`, {
      hint: 'Choose a release version.',
    });
  }
  return {
    type: 'vanilla',
    mcVersion,
    loaderVersion: null,
    build: null,
    installerVersion: null,
    url: meta.serverUrl,
    fileName: `server-${mcVersion}.jar`,
    checksumType: 'sha1',
    checksum: meta.serverSha1,
    sizeBytes: meta.serverSize,
    javaMajor: meta.javaMajor ?? requiredJavaMajorFor(mcVersion),
    installMethod: 'jar',
  };
}

export const vanillaProvider: VersionProvider = {
  type: 'vanilla',
  listVersions: listVanillaVersions,
  resolve: resolveVanilla,
};

/** Returns the newest release and whether it is newer than `current` (used for update checks). */
export async function latestVanillaRelease(ctx: ProviderContext): Promise<string | null> {
  try {
    const manifest = await getManifest(ctx);
    return manifest.latest.release ?? null;
  } catch {
    return null;
  }
}

export function isNewerRelease(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

export { requiredJavaMajorForMc };
export { requiredJavaMajorFor };
