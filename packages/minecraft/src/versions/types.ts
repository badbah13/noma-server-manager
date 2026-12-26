import type { ResolvedVersion, ServerType, VersionDescriptor } from '@noma/shared';
import { JsonCache } from '../cache';

export interface ProviderContext {
  cache: JsonCache;
}

export interface ResolveOptions {
  loaderVersion?: string | null;
  build?: string | null;
}

export interface VersionProvider {
  type: ServerType;
  listVersions(ctx: ProviderContext): Promise<VersionDescriptor[]>;
  resolve(mcVersion: string, ctx: ProviderContext, opts?: ResolveOptions): Promise<ResolvedVersion>;
}

export function defaultContext(): ProviderContext {
  return { cache: new JsonCache(null) };
}

export function versionNotFound(typeLabel: string, mcVersion: string, extra?: string) {
  return {
    code: 'VERSION_NOT_FOUND',
    message: `${typeLabel} is not available for Minecraft ${mcVersion}.${extra ? ` ${extra}` : ''}`,
    hint: 'Choose another Minecraft version or another server software.',
  };
}
