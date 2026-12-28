import path from 'node:path';
import { resolveDataDir } from '../../paths';

export type BoreDownloadState = 'not-installed' | 'downloading' | 'ready' | 'failed';

export interface BoreReleaseAsset {
  name: string;
  download_url: string;
  browser_download_url?: string;
}

export interface BoreRelease {
  tag_name: string;
  name: string;
  assets: BoreReleaseAsset[];
}

export interface BoreDownloadInfo {
  version: string;
  url: string;
  filePath: string;
}

/** Pure: pick the Windows x86_64 asset from a release. */
export function selectBoreAsset(release: BoreRelease): BoreReleaseAsset | null {
  // Prefer the asset naming used by current bore releases (v0.6.0+).
  for (const asset of release.assets ?? []) {
    if (asset.name.toLowerCase().endsWith('x86_64-pc-windows-msvc.zip')) return asset;
  }
  // Fall back to the older asset name for previous releases.
  for (const asset of release.assets ?? []) {
    if (asset.name === 'windows-x86_64.zip') return asset;
  }
  return null;
}

/** Pure: build the per-user install path for bore.exe. */
export function boreInstallPath(dataDir?: string): string {
  const dir = dataDir ?? resolveDataDir();
  return path.join(dir, 'bore.exe');
}

/** Pure: given a release, return the Windows x86_64 download URL or null. */
export function resolveBoreUrl(release: BoreRelease): string | null {
  const asset = selectBoreAsset(release);
  return asset?.download_url ?? null;
}
