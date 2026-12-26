import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { err, validatePlayerName } from '@noma/shared';
import { parseNbt, writeNbt, type NbtCompound, type NbtRoot, type NbtTag } from './nbt';

// ------------------------------------------------------------------ commands

export type PlayerConsoleAction = 'ban' | 'unban' | 'kick' | 'give';

export interface PlayerCommandInput {
  action: PlayerConsoleAction;
  name: unknown;
  reason?: string;
  item?: unknown;
  count?: unknown;
}

const ITEM_ID_PATTERN = /^[a-z0-9_.-]+(?::[a-z0-9_./-]+)?$/i;
export const MAX_GIVE_COUNT = 6400;

export function validateItemId(item: unknown): string {
  if (typeof item !== 'string') throw err.invalid('Enter a Minecraft item id, for example minecraft:diamond.');
  const clean = item.trim().toLowerCase();
  if (!clean || clean.length > 100 || !ITEM_ID_PATTERN.test(clean)) {
    throw err.invalid('Enter a Minecraft item id, for example minecraft:diamond or diamond.');
  }
  return clean;
}

export function validateGiveCount(count: unknown): number {
  if (count === undefined || count === null || count === '') return 1;
  const n = typeof count === 'number' ? count : Number(String(count).trim());
  if (!Number.isInteger(n) || n < 1 || n > MAX_GIVE_COUNT) {
    throw err.invalid(`Item count must be a whole number from 1 to ${MAX_GIVE_COUNT}.`);
  }
  return n;
}

export function cleanPlayerReason(reason: unknown): string {
  if (typeof reason !== 'string') return '';
  // Keep printable ASCII only so the reason cannot break the console command.
  return reason.replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

/**
 * Builds the real Minecraft console command for kick, ban, unban and give.
 * The command is sent to the running server console - nothing is simulated.
 */
export function buildPlayerCommand(input: PlayerCommandInput): string {
  const name = validatePlayerName(input.name);
  const reason = cleanPlayerReason(input.reason);
  switch (input.action) {
    case 'ban':
      return `ban ${name}${reason ? ` ${reason}` : ''}`;
    case 'unban':
      return `pardon ${name}`;
    case 'kick':
      return `kick ${name}${reason ? ` ${reason}` : ''}`;
    case 'give': {
      const item = validateItemId(input.item);
      const count = validateGiveCount(input.count);
      return `give ${name} ${item} ${count}`;
    }
    default:
      throw err.invalid('That player command is not supported. Use ban, unban, kick or give.');
  }
}

// ------------------------------------------------------------------ inventory NBT

export interface InventorySlot {
  index: number;
  slot: number;
  id: string;
  count: number;
  name: string | null;
}

export interface InventoryChange {
  index: unknown;
  clear?: boolean;
  itemId?: unknown;
  count?: unknown;
}

export const MAX_STACK_COUNT = 64;

function compoundOf(tag: NbtTag | undefined): NbtCompound | null {
  return tag && tag.type === 10 ? tag.value : null;
}

function numberOf(tag: NbtTag | undefined): number | null {
  if (!tag) return null;
  switch (tag.type) {
    case 1:
    case 2:
    case 3:
    case 5:
    case 6:
      return tag.value;
    case 4:
      return Number(tag.value);
    default:
      return null;
  }
}

function stringOf(tag: NbtTag | undefined): string | null {
  return tag && tag.type === 8 ? tag.value : null;
}

function inventoryList(root: NbtCompound): { type: 9; itemType: number; value: NbtTag[] } | null {
  const inv = root.Inventory;
  return inv && inv.type === 9 ? inv : null;
}

function itemCount(item: NbtCompound): number {
  // Minecraft 1.20.5 and newer use "count" (int); older versions use "Count" (byte).
  const n = numberOf(item.count) ?? numberOf(item.Count) ?? 1;
  return Math.max(0, Math.round(n));
}

function displayName(item: NbtCompound): string | null {
  const tagComp = compoundOf(item.tag);
  const display = tagComp ? compoundOf(tagComp.display) : null;
  const raw = display ? stringOf(display.Name) : null;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { text?: string; translate?: string };
    return parsed.text ?? parsed.translate ?? null;
  } catch {
    return raw;
  }
}

export function readInventorySlots(root: NbtCompound): InventorySlot[] {
  const list = inventoryList(root);
  if (!list) return [];
  const out: InventorySlot[] = [];
  list.value.forEach((entry, index) => {
    const item = compoundOf(entry);
    if (!item) return;
    const id = stringOf(item.id);
    if (!id) return;
    out.push({
      index,
      slot: Math.round(numberOf(item.Slot) ?? 0),
      id,
      count: itemCount(item),
      name: displayName(item),
    });
  });
  return out;
}

function validateSlotIndex(list: { value: NbtTag[] }, index: unknown): number {
  const n = typeof index === 'number' ? index : Number(String(index ?? '').trim());
  if (!Number.isInteger(n) || n < 0 || n >= list.value.length) {
    throw err.invalid('That inventory slot does not exist. Reload the inventory and try again.');
  }
  return n;
}

/**
 * Applies one change to the player's Inventory list: change the item id, change the count,
 * or clear (remove) the slot. Other tags and other slots are kept exactly as they were.
 */
export function applyInventoryChange(root: NbtCompound, change: InventoryChange): void {
  const list = inventoryList(root);
  if (!list) throw err.invalid('This player has no inventory in the player data file yet.');
  const index = validateSlotIndex(list, change.index);
  const clear = change.clear === true;
  const hasItem = change.itemId !== undefined && change.itemId !== null && String(change.itemId).trim() !== '';
  const hasCount = change.count !== undefined && change.count !== null && String(change.count).trim() !== '';
  if (!clear && !hasItem && !hasCount) {
    throw err.invalid('Enter a new item id or count, or clear the slot.');
  }
  if (clear) {
    list.value.splice(index, 1);
    return;
  }
  const item = compoundOf(list.value[index]);
  if (!item) throw err.invalid('That inventory slot is empty.');
  if (hasItem) {
    const id = validateItemId(change.itemId);
    item.id = { type: 8, value: id };
  }
  if (hasCount) {
    const raw = typeof change.count === 'number' ? change.count : Number(String(change.count).trim());
    if (!Number.isInteger(raw) || raw < 1 || raw > MAX_STACK_COUNT) {
      throw err.invalid(`Count must be a whole number from 1 to ${MAX_STACK_COUNT}.`);
    }
    const existing = item.count ?? item.Count;
    if (existing && existing.type === 3) item.count = { type: 3, value: raw };
    else if (existing && existing.type === 1) item.Count = { type: 1, value: raw };
    else if (existing && existing.type === 2) item.Count = { type: 2, value: raw };
    else item.count = { type: 3, value: raw };
  }
}

// ------------------------------------------------------------------ player files

export interface PlayerDataLayout {
  kind: 'players' | 'legacy';
  dataDir: string;
  statsDir: string;
  advancementsDir: string;
}

/**
 * Minecraft 26.x keeps player files in world/players/data, world/players/stats and
 * world/players/advancements. Older worlds use world/playerdata, world/stats and
 * world/advancements. This picks the layout that exists on disk.
 */
export async function resolvePlayerDataLayout(serverDir: string, worldName: string): Promise<PlayerDataLayout> {
  const worldDir = path.join(serverDir, worldName);
  const playersDir = path.join(worldDir, 'players');
  try {
    const st = await fs.stat(playersDir);
    if (st.isDirectory()) {
      return {
        kind: 'players',
        dataDir: path.join(playersDir, 'data'),
        statsDir: path.join(playersDir, 'stats'),
        advancementsDir: path.join(playersDir, 'advancements'),
      };
    }
  } catch {
    // No world/players folder - use the older layout.
  }
  return {
    kind: 'legacy',
    dataDir: path.join(worldDir, 'playerdata'),
    statsDir: path.join(worldDir, 'stats'),
    advancementsDir: path.join(worldDir, 'advancements'),
  };
}

export interface PlayerFileSet {
  dataFile: string;
  statsFile: string;
  advancementsFile: string;
}

export function playerFilePaths(layout: PlayerDataLayout, uuid: string): PlayerFileSet {
  return {
    dataFile: path.join(layout.dataDir, `${uuid}.dat`),
    statsFile: path.join(layout.statsDir, `${uuid}.json`),
    advancementsFile: path.join(layout.advancementsDir, `${uuid}.json`),
  };
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function backupPlayerFiles(
  serverDir: string,
  playerName: string,
  files: Array<{ folder: string; file: string; label: string }>,
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(serverDir, 'noma-player-backups', `${playerName}-${stamp}`);
  let copied = 0;
  for (const f of files) {
    if (!(await exists(f.file))) continue;
    const targetDir = path.join(backupDir, f.folder);
    await fs.mkdir(targetDir, { recursive: true });
    await fs.copyFile(f.file, path.join(targetDir, path.basename(f.file)));
    copied += 1;
  }
  if (copied === 0) {
    await fs.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
    throw err.invalid(`No ${files[0]?.label ?? 'player'} file was found for ${playerName}.`);
  }
  return backupDir;
}

async function readPlayerRoot(file: string, playerName: string): Promise<NbtRoot> {
  let gz: Buffer;
  try {
    gz = await fs.readFile(file);
  } catch {
    throw err.invalid(`No player data file was found for ${playerName}. The player must join the server once first.`);
  }
  try {
    return parseNbt(gunzipSync(gz));
  } catch {
    throw err.invalid(`The player data file for ${playerName} could not be read. It may be damaged or not a Java player file.`);
  }
}

/** Writes the whole file to a temp file first, then replaces the real file, so a crash never leaves a half-edited file. */
async function writeFileAtomic(file: string, data: Buffer): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

export interface PlayerInventoryResult {
  slots: InventorySlot[];
  backupDir: string | null;
  filePath: string;
}

export async function readPlayerInventoryFile(serverDir: string, worldName: string, playerName: string, uuid: string): Promise<PlayerInventoryResult> {
  const layout = await resolvePlayerDataLayout(serverDir, worldName);
  const files = playerFilePaths(layout, uuid);
  const root = await readPlayerRoot(files.dataFile, playerName);
  return { slots: readInventorySlots(root.root.value), backupDir: null, filePath: files.dataFile };
}

export async function editPlayerInventoryFile(
  serverDir: string,
  worldName: string,
  playerName: string,
  uuid: string,
  change: InventoryChange,
): Promise<Omit<PlayerInventoryResult, 'backupDir'> & { backupDir: string }> {
  const layout = await resolvePlayerDataLayout(serverDir, worldName);
  const files = playerFilePaths(layout, uuid);
  // Validate the edit on the current data before any file is copied or changed.
  const root = await readPlayerRoot(files.dataFile, playerName);
  applyInventoryChange(root.root.value, change);
  // Backup first, then write a new gzip file through a temp file and rename it over the original.
  const backupDir = await backupPlayerFiles(serverDir, playerName, [
    { folder: 'playerdata', file: files.dataFile, label: 'player data' },
  ]);
  const data = gzipSync(writeNbt(root));
  try {
    await writeFileAtomic(files.dataFile, data);
  } catch (e) {
    throw err.invalid(`The player data file could not be saved: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { slots: readInventorySlots(root.root.value), backupDir, filePath: files.dataFile };
}

export interface PlayerDeleteResult {
  backupDir: string;
  deleted: string[];
}

export async function deletePlayerDataFiles(
  serverDir: string,
  worldName: string,
  playerName: string,
  uuid: string,
): Promise<PlayerDeleteResult> {
  const layout = await resolvePlayerDataLayout(serverDir, worldName);
  const files = playerFilePaths(layout, uuid);
  const backupDir = await backupPlayerFiles(serverDir, playerName, [
    { folder: 'playerdata', file: files.dataFile, label: 'player data' },
    { folder: 'stats', file: files.statsFile, label: 'player data' },
    { folder: 'advancements', file: files.advancementsFile, label: 'player data' },
  ]);
  const deleted: string[] = [];
  for (const f of [files.dataFile, files.statsFile, files.advancementsFile]) {
    if (!(await exists(f))) continue;
    await fs.rm(f, { force: true });
    deleted.push(path.relative(serverDir, f).replace(/\\/g, '/'));
  }
  return { backupDir, deleted };
}
