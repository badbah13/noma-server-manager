import fs from 'node:fs/promises';
import path from 'node:path';
import { validateUuid, type PlayerEntry } from '@noma/shared';
import { resolvePlayerDataLayout } from './player-data';

interface WhitelistJsonEntry {
  uuid?: string;
  name?: string;
}

interface OpsJsonEntry {
  uuid?: string;
  name?: string;
  level?: number;
}

interface BannedPlayersJsonEntry {
  uuid?: string;
  name?: string;
  reason?: string;
  expires?: string;
}

interface UserCacheEntry {
  name?: string;
  uuid?: string;
}

export function safeJsonArray<T>(text: string): T[] {
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

async function readTextOrNull(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

export function parseWhitelist(text: string | null): Array<{ name: string; uuid: string | null }> {
  if (!text) return [];
  const out: Array<{ name: string; uuid: string | null }> = [];
  for (const entry of safeJsonArray<WhitelistJsonEntry>(text)) {
    if (typeof entry?.name === 'string' && entry.name.trim()) {
      out.push({ name: entry.name.trim(), uuid: validateUuid(entry.uuid) });
    }
  }
  return out;
}

export function parseOps(text: string | null): Array<{ name: string; uuid: string | null; level: number }> {
  if (!text) return [];
  const out: Array<{ name: string; uuid: string | null; level: number }> = [];
  for (const entry of safeJsonArray<OpsJsonEntry>(text)) {
    if (typeof entry?.name === 'string' && entry.name.trim()) {
      out.push({
        name: entry.name.trim(),
        uuid: validateUuid(entry.uuid),
        level: typeof entry.level === 'number' && entry.level >= 1 && entry.level <= 4 ? entry.level : 4,
      });
    }
  }
  return out;
}

export function parseBannedPlayers(text: string | null): Array<{ name: string; uuid: string | null; reason: string | null; expires: string | null }> {
  if (!text) return [];
  const out: Array<{ name: string; uuid: string | null; reason: string | null; expires: string | null }> = [];
  for (const entry of safeJsonArray<BannedPlayersJsonEntry>(text)) {
    if (typeof entry?.name === 'string' && entry.name.trim()) {
      out.push({
        name: entry.name.trim(),
        uuid: validateUuid(entry.uuid),
        reason: typeof entry.reason === 'string' ? entry.reason : null,
        expires: typeof entry.expires === 'string' ? entry.expires : null,
      });
    }
  }
  return out;
}

export function parseUserCache(text: string | null): Array<{ name: string; uuid: string | null }> {
  if (!text) return [];
  const out: Array<{ name: string; uuid: string | null }> = [];
  for (const entry of safeJsonArray<UserCacheEntry>(text)) {
    if (typeof entry?.name === 'string' && entry.name.trim()) {
      out.push({ name: entry.name.trim(), uuid: validateUuid(entry.uuid) });
    }
  }
  return out;
}

/** Reads play time in ticks from a vanilla stats JSON file. Returns seconds, or null when absent. */
export function parsePlaytimeSeconds(statsText: string): number | null {
  try {
    const json = JSON.parse(statsText) as {
      stats?: Record<string, Record<string, number>>;
      'stat.playOneMinute'?: number;
    };
    const custom = json.stats?.['minecraft:custom'];
    const ticks = custom?.['minecraft:play_time'] ?? json['stat.playOneMinute'];
    if (typeof ticks === 'number' && Number.isFinite(ticks) && ticks >= 0) {
      return Math.floor(ticks / 20);
    }
    return null;
  } catch {
    return null;
  }
}

export interface PlayerDataFiles {
  whitelist: string | null;
  ops: string | null;
  banned: string | null;
  usercache: string | null;
}

export async function readPlayerDataFiles(serverDir: string): Promise<PlayerDataFiles> {
  const [whitelist, ops, banned, usercache] = await Promise.all([
    readTextOrNull(path.join(serverDir, 'whitelist.json')),
    readTextOrNull(path.join(serverDir, 'ops.json')),
    readTextOrNull(path.join(serverDir, 'banned-players.json')),
    readTextOrNull(path.join(serverDir, 'usercache.json')),
  ]);
  return { whitelist, ops, banned, usercache };
}

async function listStatsFiles(statsDir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const dir = statsDir;
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return map;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const uuid = validateUuid(name.slice(0, -5));
    if (uuid) map.set(uuid, path.join(dir, name));
  }
  return map;
}

export interface BuildPlayersOptions {
  serverDir: string;
  worldName: string;
  onlineNames: string[];
}

/**
 * Builds the player list from real server files: whitelist.json, ops.json, banned-players.json,
 * usercache.json, world stats and player data files. Nothing is simulated.
 */
export async function buildPlayerEntries(opts: BuildPlayersOptions): Promise<PlayerEntry[]> {
  const { serverDir, worldName, onlineNames } = opts;
  const files = await readPlayerDataFiles(serverDir);
  const whitelist = parseWhitelist(files.whitelist);
  const ops = parseOps(files.ops);
  const banned = parseBannedPlayers(files.banned);
  const usercache = parseUserCache(files.usercache);
  const layout = await resolvePlayerDataLayout(serverDir, worldName);
  const statsFiles = await listStatsFiles(layout.statsDir);
  const onlineSet = new Set(onlineNames);

  const entries = new Map<string, PlayerEntry>();
  const keyOf = (name: string, uuid: string | null) => (uuid ? `u:${uuid}` : `n:${name.toLowerCase()}`);
  const ensure = (name: string, uuid: string | null): PlayerEntry => {
    const key = keyOf(name, uuid);
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        name,
        uuid,
        online: onlineSet.has(name),
        op: false,
        opLevel: null,
        whitelisted: false,
        banned: false,
        banReason: null,
        banExpires: null,
        lastSeen: null,
        playtimeSeconds: null,
        source: 'usercache',
      };
      entries.set(key, entry);
    }
    return entry;
  };

  for (const w of whitelist) {
    const e = ensure(w.name, w.uuid);
    e.whitelisted = true;
  }
  for (const o of ops) {
    const e = ensure(o.name, o.uuid);
    e.op = true;
    e.opLevel = o.level;
  }
  for (const b of banned) {
    const e = ensure(b.name, b.uuid);
    e.banned = true;
    e.banReason = b.reason;
    e.banExpires = b.expires;
  }
  for (const u of usercache) {
    if (!u.uuid) continue;
    // Avoid duplicate entries when a whitelist entry has the same UUID but different case.
    const known = entries.get(keyOf(u.name, u.uuid));
    if (!known) ensure(u.name, u.uuid);
  }
  for (const name of onlineNames) {
    const existing = Array.from(entries.values()).find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      existing.online = true;
    } else {
      ensure(name, null).online = true;
    }
  }

  // Attach playtime and last seen from the world files where available.
  for (const entry of entries.values()) {
    if (entry.uuid) {
      const statsFile = statsFiles.get(entry.uuid);
      if (statsFile) {
        try {
          entry.playtimeSeconds = parsePlaytimeSeconds(await fs.readFile(statsFile, 'utf8'));
        } catch {
          // ignore
        }
      }
      try {
        const st = await fs.stat(path.join(layout.dataDir, `${entry.uuid}.dat`));
        entry.lastSeen = st.mtime.toISOString();
      } catch {
        // The player has no playerdata file yet.
      }
    }
  }

  return Array.from(entries.values()).sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.op !== b.op) return a.op ? -1 : 1;
    if (a.whitelisted !== b.whitelisted) return a.whitelisted ? -1 : 1;
    if (a.banned !== b.banned) return a.banned ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** Parses the response of the Minecraft "list" command. Handles old and new wording. */
export function parseListResponse(text: string): { online: number; max: number | null; players: string[] } | null {
  const clean = text.replace(/§./g, '');
  let m = /There are (\d+)\s*(?:of a max(?: of)?\s*(\d+))?\s*players online[^:]*:?\s*(.*)$/i.exec(clean);
  if (!m) {
    const m2 = /There are (\d+)\/(\d+) players online:?\s*(.*)$/i.exec(clean);
    if (m2) m = m2;
  }
  if (!m) return null;
  const online = Number(m[1]);
  const max = m[2] !== undefined ? Number(m[2]) : null;
  const rest = (m[3] ?? '').trim();
  const players = rest ? rest.split(',').map((p) => p.trim()).filter(Boolean) : [];
  return { online, max, players };
}
