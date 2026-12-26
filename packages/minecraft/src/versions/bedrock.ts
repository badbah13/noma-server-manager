import { NomaError, type ResolvedVersion, type VersionDescriptor } from '@noma/shared';
import { TTL } from '../cache';
import { fetchJson } from '../http';
import type { ProviderContext, VersionProvider } from './types';

export const BEDROCK_LINKS_URL = 'https://net-secondary.web.minecraft-services.net/api/v1.0/download/links';

interface BedrockLinksResponse {
  result?: {
    links?: Array<{ downloadType?: string; downloadUrl?: string }>;
  };
}

export async function getBedrockDownloadUrl(ctx: ProviderContext, preview = false): Promise<{ version: string; url: string } | null> {
  const data = await ctx.cache.wrap('bedrock:links', TTL.tenMinutes, () => fetchJson<BedrockLinksResponse>(BEDROCK_LINKS_URL));
  const want = preview ? 'serverBedrockPreviewWindows' : 'serverBedrockWindows';
  const link = data.result?.links?.find((l) => l.downloadType === want) ?? data.result?.links?.find((l) => l.downloadType === 'serverBedrockWindows');
  if (!link?.downloadUrl) return null;
  const m = /bedrock-server-(.+)\.zip$/i.exec(link.downloadUrl);
  const version = m?.[1] ?? 'latest';
  return { version, url: link.downloadUrl };
}

export async function listBedrockVersions(ctx: ProviderContext): Promise<VersionDescriptor[]> {
  const found = await getBedrockDownloadUrl(ctx);
  if (!found) return [];
  return [{ type: 'bedrock', version: found.version, latest: true, channel: 'release' }];
}

export async function resolveBedrock(mcVersion: string, ctx: ProviderContext): Promise<ResolvedVersion> {
  const found = await getBedrockDownloadUrl(ctx);
  if (!found) {
    throw new NomaError('VERSION_NOT_FOUND', 'The official Bedrock Dedicated Server download is not available right now.', {
      hint: 'Check your internet connection and try again.',
    });
  }
  // Accept either the exact advertised version or "latest".
  if (mcVersion && mcVersion !== 'latest' && mcVersion !== found.version) {
    throw new NomaError('VERSION_NOT_FOUND', `Bedrock Dedicated Server ${mcVersion} is not available. The current official release is ${found.version}.`, {
      hint: 'Choose the current Bedrock version.',
    });
  }
  return {
    type: 'bedrock',
    mcVersion: found.version,
    loaderVersion: null,
    build: null,
    installerVersion: null,
    url: found.url,
    fileName: `bedrock-server-${found.version}.zip`,
    checksumType: 'none',
    checksum: null,
    sizeBytes: null,
    javaMajor: null,
    installMethod: 'zip',
  };
}

export const bedrockProvider: VersionProvider = {
  type: 'bedrock',
  listVersions: listBedrockVersions,
  resolve: resolveBedrock,
};