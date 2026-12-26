import {
  SERVER_TYPE_LABELS,
  compareVersions,
  err,
  isModdedType,
  isPluginType,
  type ResolvedVersion,
  type ServerRecord,
  type UpdateApplyResult,
  type UpdateCandidate,
  type UpdateCheckResult,
} from '@noma/shared';
import {
  checkModrinthUpdates,
  installServerSoftware,
  latestVanillaRelease,
  listVersions,
  resolveVersion,
  javaMajorFor,
} from '@noma/minecraft';
import type { ContentKind } from '@noma/minecraft';
import { evaluateJavaCompatibility } from '@noma/java';
import type { ServerManager } from './server-manager';

function truncate(text: string | null | undefined, max: number): string {
  if (!text) return '';
  const clean = text.replace(/\r/g, '').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

interface CachedCheck {
  result: UpdateCheckResult;
  checkedAt: number;
}

/**
 * Finds updates for the server software, Minecraft itself, mods and plugins.
 * Updates are never applied automatically - the user must confirm, and a backup is made first.
 */
export class UpdateService {
  private readonly manager: ServerManager;
  private readonly cache = new Map<string, CachedCheck>();

  constructor(manager: ServerManager) {
    this.manager = manager;
  }

  hasCachedUpdate(serverId: string): boolean {
    const c = this.cache.get(serverId);
    if (!c) return false;
    return Boolean(c.result.serverSoftware || c.result.minecraft || c.result.mods.length || c.result.plugins.length);
  }

  cachedResult(serverId: string): UpdateCheckResult | null {
    return this.cache.get(serverId)?.result ?? null;
  }

  invalidate(serverId: string): void {
    this.cache.delete(serverId);
  }

  private currentSoftwareLabel(server: ServerRecord): string {
    if (server.type === 'fabric') return server.loaderVersion ? `Fabric loader ${server.loaderVersion}` : 'Fabric';
    if (server.type === 'forge') return server.loaderVersion ? `Forge ${server.loaderVersion}` : 'Forge';
    if (server.type === 'neoforge') return server.loaderVersion ? `NeoForge ${server.loaderVersion}` : 'NeoForge';
    if (server.type === 'paper' || server.type === 'purpur') return server.build ? `build ${server.build}` : 'unknown build';
    return `Minecraft ${server.mcVersion}`;
  }

  private async checkSoftware(server: ServerRecord): Promise<UpdateCandidate | null> {
    if (server.type === 'vanilla') return null;
    const ctx = this.manager.providerContext;
    let latest: ResolvedVersion;
    try {
      latest = await resolveVersion(server.type, server.mcVersion, ctx);
    } catch {
      return null;
    }
    const label = SERVER_TYPE_LABELS[server.type];
    if (server.type === 'paper' || server.type === 'purpur') {
      const current = server.build;
      const available = latest.build;
      if (!available || !current || String(current) === String(available)) return null;
      return {
        kind: 'server',
        id: `server:${server.type}:${available}`,
        name: `${label} ${available}`,
        current: this.currentSoftwareLabel(server),
        available: String(available),
        notes: `A newer ${label} build is available for Minecraft ${server.mcVersion}. Your worlds and configuration are kept.`,
        canApply: true,
      };
    }
    // Fabric / Forge / NeoForge: compare loader versions.
    const current = server.loaderVersion;
    const available = latest.loaderVersion;
    if (!available || !current || current === available) return null;
    let notes = `A newer ${label} loader is available for Minecraft ${server.mcVersion}.`;
    if (server.type === 'forge' || server.type === 'neoforge') {
      notes += ' The installer runs again in the server folder; your worlds, mods and configuration are kept.';
    }
    return {
      kind: 'server',
      id: `server:${server.type}:${available}`,
      name: `${label} ${available}`,
      current: this.currentSoftwareLabel(server),
      available,
      notes,
      canApply: true,
    };
  }

  private async checkMinecraft(server: ServerRecord): Promise<UpdateCandidate | null> {
    const ctx = this.manager.providerContext;
    let latest: string | null = null;
    try {
      latest = await latestVanillaRelease(ctx);
    } catch {
      return null;
    }
    if (!latest || compareVersions(latest, server.mcVersion) <= 0) return null;
    let canApply = true;
    let reason: string | null = null;
    if (server.type === 'vanilla' || server.type === 'paper' || server.type === 'purpur') {
      if (server.type !== 'vanilla') {
        try {
          const versions = await listVersions(server.type, ctx);
          if (!versions.some((v) => v.version === latest)) {
            canApply = false;
            reason = `${SERVER_TYPE_LABELS[server.type]} ${latest} is not available yet.`;
          }
        } catch {
          canApply = false;
          reason = 'Noma could not check whether the server software supports this Minecraft version.';
        }
      }
    } else if (server.type === 'fabric') {
      canApply = false;
      reason = 'Fabric mods may not work on a new Minecraft version. Reinstall Fabric for the new version after updating your mods.';
    } else {
      canApply = false;
      reason = `${SERVER_TYPE_LABELS[server.type]} needs a full new installation for a new Minecraft version. Create the server again with the new version and copy your world.`;
    }
    if (canApply) {
      try {
        const required = await javaMajorFor(ctx, latest);
        const compat = evaluateJavaCompatibility(latest, server.javaMajor, required);
        if (!compat.compatible) {
          canApply = false;
          reason = `Minecraft ${latest} needs Java ${compat.requiredMajor}. This server is set to Java ${server.javaMajor ?? 'unknown'}. Select a compatible Java first.`;
        }
      } catch {
        // If the Java requirement cannot be checked, keep the update allowed; the start will validate it.
      }
    }
    let notes = `Minecraft ${latest} is available. Worlds are upgraded when the server first starts and cannot be opened by older versions afterwards.`;
    if (reason) notes += ` ${reason}`;
    return {
      kind: 'mc',
      id: `mc:${latest}`,
      name: `Minecraft ${latest}`,
      current: server.mcVersion,
      available: latest,
      targetMcVersion: latest,
      notes,
      canApply,
      applyBlockedReason: reason,
    };
  }

  private async checkContent(server: ServerRecord, kind: ContentKind): Promise<UpdateCandidate[]> {
    const records = kind === 'mod' ? this.manager.store.listMods(server.id) : this.manager.store.listPlugins(server.id);
    const hashes = records.map((r) => r.sha512).filter((h): h is string => Boolean(h));
    if (hashes.length === 0) return [];
    let byHash: Awaited<ReturnType<typeof checkModrinthUpdates>> = {};
    try {
      byHash = await checkModrinthUpdates({ hashes, kind, serverType: server.type, mcVersion: server.mcVersion });
    } catch {
      return [];
    }
    const candidates: UpdateCandidate[] = [];
    for (const rec of records) {
      if (!rec.sha512) continue;
      const version = byHash[rec.sha512];
      if (!version) continue;
      if (version.sha512 && version.sha512.toLowerCase() === rec.sha512.toLowerCase()) continue;
      candidates.push({
        kind,
        id: `${kind}:${rec.fileName}`,
        name: rec.name,
        current: rec.version,
        available: version.versionNumber,
        notes: `New file: ${version.fileName}${version.changelog ? `\n${truncate(version.changelog, 700)}` : ''}`,
        projectId: version.projectId,
        versionId: version.versionId,
        fileName: rec.fileName,
        canApply: true,
      });
    }
    return candidates;
  }

  async check(serverId: string): Promise<UpdateCheckResult> {
    const server = this.manager.store.getServer(serverId);
    if (!server) throw err.notFound('Server');
    const [serverSoftware, minecraft, mods, plugins] = await Promise.all([
      this.checkSoftware(server).catch(() => null),
      this.checkMinecraft(server).catch(() => null),
      isModdedType(server.type) ? this.checkContent(server, 'mod') : Promise.resolve([]),
      isPluginType(server.type) ? this.checkContent(server, 'plugin') : Promise.resolve([]),
    ]);
    const result: UpdateCheckResult = {
      checkedAt: new Date().toISOString(),
      serverSoftware,
      minecraft,
      mods,
      plugins,
    };
    this.cache.set(serverId, { result, checkedAt: Date.now() });
    this.manager.emitEvent({ type: 'servers', data: { reason: 'updates' } });
    return result;
  }

  private findCandidate(result: UpdateCheckResult, kind: UpdateCandidate['kind'], id: string): UpdateCandidate | null {
    const all: Array<UpdateCandidate | null> = [result.serverSoftware, result.minecraft, ...result.mods, ...result.plugins];
    return all.find((c) => c && c.kind === kind && c.id === id) ?? null;
  }

  async apply(serverId: string, kind: UpdateCandidate['kind'], id: string): Promise<UpdateApplyResult> {
    const server = this.manager.store.getServer(serverId);
    if (!server) throw err.notFound('Server');
    const fresh = await this.check(serverId);
    const candidate = this.findCandidate(fresh, kind, id);
    if (!candidate) {
      throw err.invalid('That update is no longer available. Run the update check again.');
    }
    if (!candidate.canApply) {
      throw err.invalid(candidate.applyBlockedReason ?? 'This update cannot be applied automatically.', 'Follow the note shown next to the update.');
    }
    const wasRunning = ['online', 'starting'].includes(this.manager.getRuntime(serverId).status);
    let backupId: string | null = null;
    try {
      if (this.manager.getRuntime(serverId).status !== 'stopped' && this.manager.getRuntime(serverId).status !== 'crashed') {
        await this.manager.stopServer(serverId);
      }
      // Always keep a safety backup before changing server files.
      const backup = await this.manager.createBackup(serverId, {
        name: 'Before update',
        note: `${candidate.name} ${candidate.current} → ${candidate.available}`,
      });
      backupId = backup.id;

      if (kind === 'mod' || kind === 'plugin') {
        if (!candidate.fileName || !candidate.versionId) throw err.invalid('The update is missing its file information.');
        const contentKind: ContentKind = kind;
        const res = await this.manager.content.replaceWithVersion(serverId, contentKind, candidate.fileName, candidate.versionId);
        this.manager.activity('update_applied', `${candidate.name} updated: ${candidate.current} → ${candidate.available}. ${res.message}`, serverId);
        if (wasRunning) await this.manager.startServer(serverId).catch(() => undefined);
        this.invalidate(serverId);
        return { updated: true, message: `${res.message} A backup was created first.`, backupId };
      }

      if (kind === 'server') {
        const current = this.manager.store.getServer(serverId)!;
        const ctx = this.manager.providerContext;
        const resolved = await resolveVersion(current.type, current.mcVersion, ctx, {
          build: current.type === 'paper' || current.type === 'purpur' ? candidate.available : null,
          loaderVersion: current.type === 'paper' || current.type === 'purpur' ? null : candidate.available,
        });
        const install = await installServerSoftware({
          dir: current.dir,
          type: current.type,
          mcVersion: current.mcVersion,
          javaPath: current.javaPath,
          loaderVersion: resolved.loaderVersion,
          build: resolved.build,
          ctx,
          onProgress: (p) => this.manager.emitEvent({ type: 'server:install', data: { serverId, ...p } }),
        });
        const updated = this.manager.store.updateServer(serverId, {
          loaderVersion: install.meta.loaderVersion,
          build: install.meta.build,
          javaMajor: resolved.javaMajor ?? current.javaMajor,
          updatedAt: new Date().toISOString(),
        });
        this.manager.activity('update_applied', `${candidate.name} installed (was ${candidate.current}).`, serverId);
        this.manager.emitEvent({ type: 'servers', data: { reason: 'updated' } });
        if (wasRunning) await this.manager.startServer(updated.id).catch(() => undefined);
        this.invalidate(serverId);
        return { updated: true, message: `${candidate.name} installed. A backup was created first.`, backupId };
      }

      // kind === 'mc'
      const current = this.manager.store.getServer(serverId)!;
      const target = candidate.targetMcVersion;
      if (!target) throw err.invalid('The update is missing the target Minecraft version.');
      const ctx = this.manager.providerContext;
      const requiredJava = await javaMajorFor(ctx, target);
      const compat = evaluateJavaCompatibility(target, current.javaMajor, requiredJava);
      if (!compat.compatible) {
        throw err.invalid(`Minecraft ${target} needs Java ${compat.requiredMajor}. Select a compatible Java in the server settings first.`);
      }
      const install = await installServerSoftware({
        dir: current.dir,
        type: current.type,
        mcVersion: target,
        javaPath: current.javaPath,
        ctx,
        onProgress: (p) => this.manager.emitEvent({ type: 'server:install', data: { serverId, ...p } }),
      });
      const updated = this.manager.store.updateServer(serverId, {
        mcVersion: target,
        loaderVersion: install.meta.loaderVersion,
        build: install.meta.build,
        javaMajor: install.resolved.javaMajor ?? current.javaMajor,
        updatedAt: new Date().toISOString(),
      });
      this.manager.activity('update_applied', `Minecraft updated: ${candidate.current} → ${target}.`, serverId);
      this.manager.emitEvent({ type: 'servers', data: { reason: 'updated' } });
      await this.manager.refreshMods(serverId).catch(() => undefined);
      await this.manager.refreshPlugins(serverId).catch(() => undefined);
      if (wasRunning) await this.manager.startServer(updated.id).catch(() => undefined);
      this.invalidate(serverId);
      return { updated: true, message: `Minecraft updated to ${target}. A backup was created first.`, backupId };
    } catch (e) {
      this.manager.activity('update_failed', `${candidate.name} update failed: ${e instanceof Error ? e.message : String(e)}`, serverId);
      if (wasRunning && this.manager.getRuntime(serverId).status === 'stopped') {
        await this.manager.startServer(serverId).catch(() => undefined);
      }
      throw e;
    }
  }
}
