import { NomaError, type ResolvedVersion, type ServerType, type VersionDescriptor } from '@noma/shared';
import type { ProviderContext, ResolveOptions, VersionProvider } from './types';
import { vanillaProvider } from './vanilla';
import { paperProvider } from './paper';
import { purpurProvider } from './purpur';
import { fabricProvider } from './fabric';
import { forgeProvider } from './forge';
import { neoforgeProvider } from './neoforge';
import { bedrockProvider } from './bedrock';

const providers: Record<ServerType, VersionProvider> = {
  vanilla: vanillaProvider,
  paper: paperProvider,
  purpur: purpurProvider,
  fabric: fabricProvider,
  forge: forgeProvider,
  neoforge: neoforgeProvider,
  bedrock: bedrockProvider,
};

export function getProvider(type: ServerType): VersionProvider {
  const p = providers[type];
  if (!p) throw new NomaError('INVALID_INPUT', `Unknown server software: ${String(type)}`);
  return p;
}

export async function listVersions(type: ServerType, ctx: ProviderContext): Promise<VersionDescriptor[]> {
  return getProvider(type).listVersions(ctx);
}

export async function resolveVersion(type: ServerType, mcVersion: string, ctx: ProviderContext, opts: ResolveOptions = {}): Promise<ResolvedVersion> {
  return getProvider(type).resolve(mcVersion, ctx, opts);
}

export * from './types';
export * from './vanilla';
export * from './paper';
export * from './purpur';
export * from './fabric';
export * from './forge';
export * from './neoforge';
export * from './bedrock';
