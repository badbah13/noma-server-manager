import { NomaError, compareVersions, type ResolvedVersion, type VersionDescriptor } from '@noma/shared';
import { TTL } from '../cache';
import { fetchText } from '../http';
import { getManifest, javaMajorFor } from './vanilla';
import type { ProviderContext, ResolveOptions, VersionProvider } from './types';

const METADATA_URL = 'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml';
export const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases/net/neoforged/neoforge';

/** NeoForge version prefix for a Minecraft version: 1.21.11 -> 21.11., 1.21 -> 21.0., 26.4.1 -> 26.4.1., 26.4 -> 26.4.0. */
export function neoforgePrefixForMc(mcVersion: string): string {
  const parts = mcVersion.split('.').map((n) => Number(n));
  if (parts[0] === 1) {
    return `${parts[1] ?? 0}.${parts[2] ?? 0}.`;
  }
  return `${parts[0] ?? 0}.${parts[1] ?? 0}.${parts[2] ?? 0}.`;
}

/** Best-effort reverse mapping from a NeoForge version to a Minecraft version. */
export function mcVersionFromNeoForge(neoVersion: string): string | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/.exec(neoVersion);
  if (!m) return null;
  const [p0, p1, p2] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (p0 >= 26) {
    return p2 === 0 ? `${p0}.${p1}` : `${p0}.${p1}.${p2}`;
  }
  return p1 === 0 ? `1.${p0}` : `1.${p0}.${p1}`;
}

function isPrerelease(version: string): boolean {
  return /-|alpha|beta/.test(version);
}

export async function listNeoForgeRawVersions(ctx: ProviderContext): Promise<string[]> {
  return ctx.cache.wrap('neoforge:versions', TTL.tenMinutes, async () => {
    const xml = await fetchText(METADATA_URL);
    const versions: string[] = [];
    for (const m of xml.matchAll(/<version>([^<]+)<\/version>/g)) {
      const v = m[1]!.trim();
      if (v.includes('+')) continue; // snapshot builds with build metadata are skipped
      versions.push(v);
    }
    return versions;
  }) as Promise<string[]>;
}

export function neoforgeVersionsForMc(all: string[], mcVersion: string): string[] {
  const prefix = neoforgePrefixForMc(mcVersion);
  return all
    .filter((v) => v.startsWith(prefix))
    .sort((a, b) => compareVersions(b.split('-')[0]!, a.split('-')[0]!));
}

export async function listNeoForgeVersions(ctx: ProviderContext): Promise<VersionDescriptor[]> {
  const [all, manifest] = await Promise.all([listNeoForgeRawVersions(ctx), getManifest(ctx)]);
  const out: VersionDescriptor[] = [];
  for (const v of manifest.versions) {
    if (v.type !== 'release') continue;
    const matches = neoforgeVersionsForMc(all, v.id);
    if (matches.length === 0) continue;
    const stable = matches.find((m) => !isPrerelease(m));
    out.push({
      type: 'neoforge',
      version: v.id,
      loaderVersion: stable ?? matches[0]!,
      channel: stable ? 'stable' : 'beta',
      releaseTime: v.releaseTime,
    });
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

export async function resolveNeoForge(mcVersion: string, ctx: ProviderContext, opts: ResolveOptions = {}): Promise<ResolvedVersion> {
  const all = await listNeoForgeRawVersions(ctx);
  const matches = neoforgeVersionsForMc(all, mcVersion);
  if (matches.length === 0) {
    throw new NomaError('VERSION_NOT_FOUND', `NeoForge is not available for Minecraft ${mcVersion}.`, {
      hint: 'Check the version picker for versions that NeoForge supports.',
    });
  }
  let version: string | undefined;
  if (opts.loaderVersion) {
    version = all.find((v) => v === opts.loaderVersion);
    if (!version) throw new NomaError('VERSION_NOT_FOUND', `NeoForge ${opts.loaderVersion} was not found.`);
  } else {
    version = matches.find((m) => !isPrerelease(m)) ?? matches[0];
  }
  if (!version) throw new NomaError('VERSION_NOT_FOUND', `NeoForge is not available for Minecraft ${mcVersion}.`);
  const base = `${NEOFORGE_MAVEN}/${encodeURIComponent(version)}/neoforge-${version}-installer.jar`;
  let checksum: string | null = null;
  try {
    const sha1 = (await fetchText(`${base}.sha1`, { retries: 1 })).trim().split(/\s+/)[0] ?? '';
    if (/^[0-9a-f]{40}$/i.test(sha1)) checksum = sha1;
  } catch {
    // No checksum published.
  }
  return {
    type: 'neoforge',
    mcVersion,
    loaderVersion: version,
    build: null,
    installerVersion: version,
    url: base,
    fileName: `neoforge-${version}-installer.jar`,
    checksumType: checksum ? 'sha1' : 'none',
    checksum,
    sizeBytes: null,
    javaMajor: await javaMajorFor(ctx, mcVersion),
    installMethod: 'installer',
  };
}

export async function latestNeoForgeVersion(ctx: ProviderContext, mcVersion: string): Promise<string | null> {
  const all = await listNeoForgeRawVersions(ctx);
  const matches = neoforgeVersionsForMc(all, mcVersion);
  return matches.find((m) => !isPrerelease(m)) ?? matches[0] ?? null;
}

export const neoforgeProvider: VersionProvider = {
  type: 'neoforge',
  listVersions: listNeoForgeVersions,
  resolve: resolveNeoForge,
};
