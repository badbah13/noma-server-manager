import fs from 'node:fs/promises';
import path from 'node:path';
import {
  NomaError,
  err,
  isModdedType,
  isPluginType,
  sanitizeUploadName,
  type ContentSearchResult,
  type ContentVersion,
  type ModRecord,
  type PluginRecord,
  type ServerRecord,
} from '@noma/shared';
import {
  checkModrinthUpdates,
  getModrinthVersion,
  getModrinthVersions,
  loadersFor,
  modsDirFor,
  pluginsDirFor,
  searchModrinth,
  type ContentKind,
} from '@noma/minecraft';
import { downloadFile } from '@noma/minecraft';
import type { ServerManager } from './server-manager';

export interface ContentUpdate {
  fileName: string;
  name: string;
  currentVersion: string;
  version: ContentVersion;
}

/**
 * Installs, removes, toggles and updates mods/plugins. Files come from Modrinth (public API) and
 * are verified by SHA-512 before they are placed in the server folder.
 */
export class ContentManager {
  private readonly manager: ServerManager;

  constructor(manager: ServerManager) {
    this.manager = manager;
  }

  private async serverFor(serverId: string, kind: ContentKind): Promise<ServerRecord> {
    const server = this.manager.store.getServer(serverId);
    if (!server) throw err.notFound('Server');
    if (kind === 'mod' && !isModdedType(server.type)) {
      throw err.invalid(`${server.type} does not use mods. Use plugins on Paper or Purpur, or create a Fabric, Forge or NeoForge server for mods.`);
    }
    if (kind === 'plugin' && !isPluginType(server.type)) {
      throw err.invalid(`${server.type} does not use plugins. Create a Paper or Purpur server, or use mods on a modded server.`);
    }
    return server;
  }

  private contentDir(server: ServerRecord, kind: ContentKind): string {
    return kind === 'mod' ? modsDirFor(server.dir) : pluginsDirFor(server.dir);
  }

  async search(serverId: string, kind: ContentKind, query: string): Promise<ContentSearchResult[]> {
    const server = await this.serverFor(serverId, kind);
    const q = typeof query === 'string' ? query.trim().slice(0, 100) : '';
    return searchModrinth({ kind, serverType: server.type, mcVersion: server.mcVersion, query: q, limit: 20 });
  }

  async versions(serverId: string, kind: ContentKind, projectId: string): Promise<ContentVersion[]> {
    const server = await this.serverFor(serverId, kind);
    return getModrinthVersions({ projectId, kind, serverType: server.type, mcVersion: server.mcVersion });
  }

  private assertVersionCompatible(server: ServerRecord, kind: ContentKind, version: ContentVersion): void {
    if (!version.gameVersions.includes(server.mcVersion)) {
      throw new NomaError('INCOMPATIBLE_CONTENT', `That file is not built for Minecraft ${server.mcVersion}.`, {
        hint: 'Choose a version that lists this Minecraft version.',
      });
    }
    const allowed = loadersFor(kind, server.type);
    const ok = version.loaders.some((l) => allowed.includes(l));
    if (!ok) {
      throw new NomaError('INCOMPATIBLE_CONTENT', `That file is for ${version.loaders.join(', ') || 'another loader'}, but this server runs ${server.type}.`);
    }
    if (!/\.jar$/i.test(version.fileName)) {
      throw new NomaError('INCOMPATIBLE_CONTENT', 'That download is not a .jar file, so it cannot be used as a mod or plugin.');
    }
  }

  /** Downloads one Modrinth version file into the server's mods/plugins folder. */
  private async downloadContentFile(server: ServerRecord, kind: ContentKind, version: ContentVersion, disabled: boolean): Promise<string> {
    this.assertVersionCompatible(server, kind, version);
    const dir = this.contentDir(server, kind);
    await fs.mkdir(dir, { recursive: true });
    const safeName = sanitizeUploadName(version.fileName);
    const finalName = disabled ? `${safeName}.disabled` : safeName;
    const target = path.join(dir, finalName);
    const tmp = path.join(dir, `.noma-${Date.now()}-${safeName}`);
    try {
      await downloadFile(version.downloadUrl, tmp, {
        checksumType: version.sha512 ? 'sha512' : version.sha1 ? 'sha1' : 'none',
        checksum: version.sha512 ?? version.sha1,
        maxBytes: 500 * 1024 * 1024,
      });
      await fs.rename(tmp, target);
      return finalName;
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      if (e instanceof NomaError) throw e;
      throw new NomaError('DOWNLOAD_FAILED', `Could not install ${version.fileName}.`, {
        hint: 'Check your internet connection and try again.',
        details: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async install(serverId: string, kind: ContentKind, versionId: string): Promise<{ installed: boolean; fileName: string; restartRequired: boolean; message: string }> {
    const server = await this.serverFor(serverId, kind);
    const version = await getModrinthVersion(versionId);
    // If a file with the same name already exists (another build), remove it first.
    const finalName = await this.downloadContentFile(server, kind, version, false);
    const restartRequired = this.isRunning(serverId);
    await this.rescan(serverId, kind);
    this.manager.activity(kind === 'mod' ? 'mod_installed' : 'plugin_installed', `Installed ${kind} ${version.name} (${version.fileName})`, serverId);
    return {
      installed: true,
      fileName: finalName,
      restartRequired,
      message: `${version.fileName} installed.${restartRequired ? ' Restart the server to load it.' : ''}`,
    };
  }

  private isRunning(serverId: string): boolean {
    const s = this.manager.getRuntime(serverId).status;
    return s === 'online' || s === 'starting' || s === 'stopping';
  }

  private assertSimpleFileName(fileName: string): string {
    if (typeof fileName !== 'string' || fileName.length === 0 || fileName.length > 255) throw err.invalid('That file name is not valid.');
    if (/[\\/\0]/.test(fileName) || fileName === '.' || fileName === '..' || fileName.startsWith('.')) throw err.invalid('That file name is not valid.');
    return fileName;
  }

  private async findContentFile(server: ServerRecord, kind: ContentKind, fileName: string): Promise<{ baseName: string; enabled: boolean; fullPath: string; actualName: string }> {
    const clean = this.assertSimpleFileName(fileName);
    const dir = this.contentDir(server, kind);
    const baseName = clean.replace(/\.disabled$/i, '');
    if (!/\.jar$/i.test(baseName)) throw err.invalid('Only .jar files can be managed here.');
    for (const candidate of [baseName, `${baseName}.disabled`]) {
      const full = path.join(dir, candidate);
      try {
        const st = await fs.stat(full);
        if (st.isFile()) return { baseName, enabled: !candidate.endsWith('.disabled'), fullPath: full, actualName: candidate };
      } catch {
        // try next candidate
      }
    }
    throw new NomaError('NOT_FOUND', `${kind === 'mod' ? 'Mod' : 'Plugin'} file "${fileName}" was not found.`);
  }

  async setEnabled(serverId: string, kind: ContentKind, fileName: string, enabled: boolean): Promise<{ enabled: boolean; restartRequired: boolean; message: string }> {
    const server = await this.serverFor(serverId, kind);
    const file = await this.findContentFile(server, kind, fileName);
    if (file.enabled !== enabled) {
      const dir = this.contentDir(server, kind);
      const target = path.join(dir, enabled ? file.baseName : `${file.baseName}.disabled`);
      await fs.rename(file.fullPath, target);
    }
    await this.rescan(serverId, kind);
    const restartRequired = this.isRunning(serverId);
    this.manager.activity(enabled ? 'content_enabled' : 'content_disabled', `${enabled ? 'Enabled' : 'Disabled'} ${file.baseName}`, serverId);
    return {
      enabled,
      restartRequired,
      message: `${file.baseName} ${enabled ? 'enabled' : 'disabled'}.${restartRequired ? ' Restart the server to apply the change.' : ''}`,
    };
  }

  async remove(serverId: string, kind: ContentKind, fileName: string): Promise<{ removed: boolean; restartRequired: boolean; message: string }> {
    const server = await this.serverFor(serverId, kind);
    const file = await this.findContentFile(server, kind, fileName);
    await fs.rm(file.fullPath, { force: true });
    await this.rescan(serverId, kind);
    const restartRequired = this.isRunning(serverId);
    this.manager.activity(kind === 'mod' ? 'mod_removed' : 'plugin_removed', `Removed ${kind} ${file.baseName}`, serverId);
    return {
      removed: true,
      restartRequired,
      message: `${file.baseName} removed.${restartRequired ? ' Restart the server to apply the change.' : ''}`,
    };
  }

  private async rescan(serverId: string, kind: ContentKind): Promise<void> {
    if (kind === 'mod') await this.manager.refreshMods(serverId);
    else await this.manager.refreshPlugins(serverId);
  }

  /** Finds newer compatible versions for installed files by their SHA-512 hash. */
  async checkUpdates(serverId: string, kind: ContentKind): Promise<ContentUpdate[]> {
    const server = await this.serverFor(serverId, kind);
    const records: Array<ModRecord | PluginRecord> = kind === 'mod' ? this.manager.store.listMods(serverId) : this.manager.store.listPlugins(serverId);
    const hashes = records.map((r) => r.sha512).filter((h): h is string => Boolean(h));
    if (hashes.length === 0) return [];
    const byHash = await checkModrinthUpdates({ hashes, kind, serverType: server.type, mcVersion: server.mcVersion });
    const updates: ContentUpdate[] = [];
    for (const rec of records) {
      if (!rec.sha512) continue;
      const version = byHash[rec.sha512];
      if (!version) continue;
      if (version.sha512 && version.sha512.toLowerCase() === rec.sha512.toLowerCase()) continue;
      updates.push({ fileName: rec.fileName, name: rec.name, currentVersion: rec.version, version });
    }
    return updates;
  }

  /**
   * Replaces an installed file with a newer Modrinth version. The caller is responsible for the
   * safety backup (UpdateService does this). The enabled/disabled state of the old file is kept.
   */
  async replaceWithVersion(serverId: string, kind: ContentKind, fileName: string, versionId: string): Promise<{ newFileName: string; oldFileName: string; message: string }> {
    const server = await this.serverFor(serverId, kind);
    const file = await this.findContentFile(server, kind, fileName);
    const version = await getModrinthVersion(versionId);
    this.assertVersionCompatible(server, kind, version);
    const dir = this.contentDir(server, kind);
    const safeName = sanitizeUploadName(version.fileName);
    if (!/\.jar$/i.test(safeName)) throw new NomaError('INCOMPATIBLE_CONTENT', 'That download is not a .jar file.');
    const newActual = file.enabled ? safeName : `${safeName}.disabled`;
    const newPath = path.join(dir, newActual);
    const tmp = path.join(dir, `.noma-update-${Date.now()}-${safeName}`);
    // Download and verify first, before touching the old file.
    try {
      await downloadFile(version.downloadUrl, tmp, {
        checksumType: version.sha512 ? 'sha512' : version.sha1 ? 'sha1' : 'none',
        checksum: version.sha512 ?? version.sha1,
        maxBytes: 500 * 1024 * 1024,
      });
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
    try {
      // If the new file name is already present (different file), remove it so the update is clean.
      if (path.resolve(newPath) !== path.resolve(file.fullPath)) {
        const existing = await fs.lstat(newPath).catch(() => null);
        if (existing?.isDirectory()) throw new NomaError('CONFLICT', `A folder named ${newActual} exists in the ${kind}s folder.`);
        await fs.rm(newPath, { force: true });
      }
      await fs.rename(tmp, newPath);
      if (path.resolve(newPath) !== path.resolve(file.fullPath)) {
        await fs.rm(file.fullPath, { force: true });
      }
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      if (e instanceof NomaError) throw e;
      throw new NomaError('UPDATE_FAILED', `The old file could not be replaced: ${e instanceof Error ? e.message : String(e)}`, {
        hint: `Close any program that is using files in the ${kind}s folder and try again.`,
      });
    }
    await this.rescan(serverId, kind);
    return { newFileName: newActual, oldFileName: file.actualName, message: `${file.baseName} updated to ${version.versionNumber}.` };
  }
}
