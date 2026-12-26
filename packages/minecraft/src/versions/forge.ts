import { NomaError, compareVersions, type ResolvedVersion, type VersionDescriptor } from '@noma/shared';
import { TTL } from '../cache';
import { fetchJson, fetchText } from '../http';
import { javaMajorFor } from './vanilla';
import type { ProviderContext, ResolveOptions, VersionProvider } from './types';

const PROMOS_URL = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';
export const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge';

interface PromosResponse {
  promos: Record<string, string>;
}

/** Forge is supported for 1.17+ (the modern installer generates @args files). */
export const FORGE_MIN_MC = '1.17';

async function getPromos(ctx: ProviderContext): Promise<Record<string, string>> {
  const res = await ctx.cache.wrap('forge:promos', TTL.tenMinutes, () => fetchJson<PromosResponse>(PROMOS_URL));
  return res.promos ?? {};
}

function forgeVersionsFromPromos(promos: Record<string, string>): Map<string, { latest: string; recommended: string | null }> {
  const map = new Map<string, { latest: string; recommended: string | null }>();
  for (const [key, value] of Object.entries(promos)) {
    const m = /^(.+)-(latest|recommended)$/.exec(key);
    if (!m) continue;
    const mc = m[1]!;
    const entry = map.get(mc) ?? { latest: value, recommended: null };
    if (m[2] === 'latest') entry.latest = value;
    else entry.recommended = value;
    map.set(mc, entry);
  }
  return map;
}

export async function listForgeVersions(ctx: ProviderContext): Promise<VersionDescriptor[]> {
  const map = forgeVersionsFromPromos(await getPromos(ctx));
  return Array.from(map.entries())
    .filter(([mc]) => compareVersions(mc, FORGE_MIN_MC) >= 0)
    .sort((a, b) => compareVersions(b[0], a[0]))
    .map(([mc, info]) => ({
      type: 'forge' as const,
      version: mc,
      loaderVersion: info.recommended ?? info.latest,
      channel: info.recommended ? 'recommended' : 'latest',
    }));
}

export async function resolveForge(mcVersion: string, ctx: ProviderContext, opts: ResolveOptions = {}): Promise<ResolvedVersion> {
  if (compareVersions(mcVersion, FORGE_MIN_MC) < 0) {
    throw new NomaError('UNSUPPORTED_VERSION', `Forge for Minecraft ${mcVersion} is not supported by Noma.`, {
      hint: 'Use Vanilla or Fabric for Minecraft versions older than 1.17.',
    });
  }
  const map = forgeVersionsFromPromos(await getPromos(ctx));
  const info = map.get(mcVersion);
  let forgeVersion = opts.loaderVersion ?? info?.recommended ?? info?.latest ?? null;
  if (opts.loaderVersion) {
    if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/.test(opts.loaderVersion) || !info) {
      throw new NomaError('INVALID_INPUT', `That Forge version is not valid for Minecraft ${mcVersion}.`);
    }
    forgeVersion = opts.loaderVersion;
  }
  if (!forgeVersion) {
    throw new NomaError('VERSION_NOT_FOUND', `Forge is not available for Minecraft ${mcVersion}.`, {
      hint: 'Choose another Minecraft version from the list.',
    });
  }
  const full = `${mcVersion}-${forgeVersion}`;
  const base = `${FORGE_MAVEN}/${full}/forge-${full}-installer.jar`;
  let checksum: string | null = null;
  let checksumType: 'sha256' | 'sha1' | 'none' = 'none';
  try {
    const sha256 = (await fetchText(`${base}.sha256`, { retries: 1 })).trim().split(/\s+/)[0] ?? '';
    if (/^[0-9a-f]{64}$/i.test(sha256)) {
      checksum = sha256;
      checksumType = 'sha256';
    }
  } catch {
    try {
      const sha1 = (await fetchText(`${base}.sha1`, { retries: 1 })).trim().split(/\s+/)[0] ?? '';
      if (/^[0-9a-f]{40}$/i.test(sha1)) {
        checksum = sha1;
        checksumType = 'sha1';
      }
    } catch {
      // No checksum published for this artifact.
    }
  }
  return {
    type: 'forge',
    mcVersion,
    loaderVersion: forgeVersion,
    build: null,
    installerVersion: forgeVersion,
    url: base,
    fileName: `forge-${full}-installer.jar`,
    checksumType,
    checksum,
    sizeBytes: null,
    javaMajor: await javaMajorFor(ctx, mcVersion),
    installMethod: 'installer',
  };
}

export async function latestForgeVersion(ctx: ProviderContext, mcVersion: string): Promise<string | null> {
  const map = forgeVersionsFromPromos(await getPromos(ctx));
  const info = map.get(mcVersion);
  return info?.recommended ?? info?.latest ?? null;
}

export const forgeProvider: VersionProvider = {
  type: 'forge',
  listVersions: listForgeVersions,
  resolve: resolveForge,
};
