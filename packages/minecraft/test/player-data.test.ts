import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { parseNbt, writeNbt, type NbtCompound, type NbtRoot, type NbtTag } from '../src/nbt';
import {
  applyInventoryChange,
  buildPlayerCommand,
  deletePlayerDataFiles,
  editPlayerInventoryFile,
  readInventorySlots,
  readPlayerInventoryFile,
  resolvePlayerDataLayout,
  type InventorySlot,
} from '../src/player-data';

const UUID = '11111111-1111-1111-1111-111111111111';

function inventoryRoot(): NbtRoot {
  const inventory: NbtTag[] = [
    {
      type: 10 as const,
      value: {
        Slot: { type: 1 as const, value: 0 },
        id: { type: 8 as const, value: 'minecraft:diamond' },
        count: { type: 3 as const, value: 12 },
        tag: {
          type: 10 as const,
          value: {
            display: { type: 10 as const, value: { Name: { type: 8 as const, value: JSON.stringify({ text: 'Shiny' }) } } },
          },
        },
      },
    },
    {
      type: 10 as const,
      value: {
        Slot: { type: 1 as const, value: 5 },
        id: { type: 8 as const, value: 'minecraft:stone' },
        Count: { type: 1 as const, value: 3 },
      },
    },
  ];
  const root: NbtCompound = {
    Health: { type: 5, value: 20 },
    UUID: { type: 4, value: BigInt('1234567890123456789') },
    Inventory: { type: 9, itemType: 10, value: inventory },
  };
  return { name: '', root: { type: 10, value: root } };
}

async function writePlayerFixture(serverDir: string, layout: 'legacy' | 'players' = 'legacy') {
  const dataDir = layout === 'players' ? path.join(serverDir, 'world', 'players', 'data') : path.join(serverDir, 'world', 'playerdata');
  const statsDir = layout === 'players' ? path.join(serverDir, 'world', 'players', 'stats') : path.join(serverDir, 'world', 'stats');
  const advDir = layout === 'players' ? path.join(serverDir, 'world', 'players', 'advancements') : path.join(serverDir, 'world', 'advancements');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(statsDir, { recursive: true });
  await fs.mkdir(advDir, { recursive: true });
  const dataFile = path.join(dataDir, `${UUID}.dat`);
  const gz = gzipSync(writeNbt(inventoryRoot()));
  await fs.writeFile(dataFile, gz);
  await fs.writeFile(path.join(statsDir, `${UUID}.json`), JSON.stringify({ stats: {} }));
  await fs.writeFile(path.join(advDir, `${UUID}.json`), JSON.stringify({ done: [] }));
  return { dataFile, gz, statsFile: path.join(statsDir, `${UUID}.json`), advFile: path.join(advDir, `${UUID}.json`) };
}

describe('buildPlayerCommand', () => {
  it('builds ban and unban commands with an optional reason', () => {
    expect(buildPlayerCommand({ action: 'ban', name: 'Alex' })).toBe('ban Alex');
    expect(buildPlayerCommand({ action: 'ban', name: 'Alex', reason: 'griefing spawn' })).toBe('ban Alex griefing spawn');
    expect(buildPlayerCommand({ action: 'unban', name: 'Alex' })).toBe('pardon Alex');
  });

  it('builds kick commands with an optional reason', () => {
    expect(buildPlayerCommand({ action: 'kick', name: 'Alex' })).toBe('kick Alex');
    expect(buildPlayerCommand({ action: 'kick', name: 'Alex', reason: 'afk' })).toBe('kick Alex afk');
  });

  it('builds give commands with default count, explicit count and lower-case item id', () => {
    expect(buildPlayerCommand({ action: 'give', name: 'Alex', item: 'minecraft:diamond' })).toBe('give Alex minecraft:diamond 1');
    expect(buildPlayerCommand({ action: 'give', name: 'Alex', item: 'Minecraft:Golden_Apple', count: 5 })).toBe('give Alex minecraft:golden_apple 5');
    expect(buildPlayerCommand({ action: 'give', name: 'Alex', item: 'diamond', count: '64' })).toBe('give Alex diamond 64');
  });

  it('keeps reasons on one line and rejects bad names, item ids and counts', () => {
    expect(buildPlayerCommand({ action: 'kick', name: 'Alex', reason: 'line1\nline2' })).toBe('kick Alex line1 line2');
    expect(() => buildPlayerCommand({ action: 'kick', name: 'bad name' })).toThrow(/player names/i);
    expect(() => buildPlayerCommand({ action: 'give', name: 'Alex', item: 'diamond; stop' })).toThrow(/item id/i);
    expect(() => buildPlayerCommand({ action: 'give', name: 'Alex', item: 'diamond', count: 0 })).toThrow(/count/i);
    expect(() => buildPlayerCommand({ action: 'give', name: 'Alex', item: 'diamond', count: 1.5 })).toThrow(/count/i);
    expect(() => buildPlayerCommand({ action: 'give', name: 'Alex', item: 'diamond', count: 99999 })).toThrow(/count/i);
  });
});

describe('NBT round trip', () => {
  it('writes and reads every tag type without loss', () => {
    const root: NbtRoot = {
      name: 'root',
      root: {
        type: 10,
        value: {
          byte: { type: 1, value: -12 },
          short: { type: 2, value: 1234 },
          int: { type: 3, value: -987654 },
          long: { type: 4, value: BigInt('-9223372036854775808') },
          float: { type: 5, value: 1.5 },
          double: { type: 6, value: 3.141592653589793 },
          bytes: { type: 7, value: Buffer.from([1, 2, 3, 255]) },
          text: { type: 8, value: 'héllo world' },
          list: { type: 9, itemType: 3, value: [{ type: 3, value: 1 }, { type: 3, value: 2 }] },
          emptyList: { type: 9, itemType: 0, value: [] },
          nested: { type: 10, value: { a: { type: 8, value: 'x' } } },
          ints: { type: 11, value: Int32Array.from([5, -5, 7]) },
          longs: { type: 12, value: BigInt64Array.from([BigInt(1), BigInt(-2)]) },
        },
      },
    };
    const parsed = parseNbt(writeNbt(root));
    expect(parsed.name).toBe('root');
    expect(parsed.root.value).toEqual(root.root.value);
    // Writing the parsed tree again gives the same bytes.
    expect(writeNbt(parsed).equals(writeNbt(root))).toBe(true);
  });

  it('reads the inventory slots from the player NBT', () => {
    const root = inventoryRoot();
    const slots = readInventorySlots(root.root.value);
    expect(slots).toEqual<InventorySlot[]>([
      { index: 0, slot: 0, id: 'minecraft:diamond', count: 12, name: 'Shiny' },
      { index: 1, slot: 5, id: 'minecraft:stone', count: 3, name: null },
    ]);
  });

  it('changes an item id, changes a count and clears a slot without touching other data', () => {
    const root = inventoryRoot();
    applyInventoryChange(root.root.value, { index: 0, itemId: 'minecraft:emerald', count: 30 });
    let slots = readInventorySlots(root.root.value);
    expect(slots[0]).toMatchObject({ index: 0, slot: 0, id: 'minecraft:emerald', count: 30, name: 'Shiny' });
    applyInventoryChange(root.root.value, { index: 1, count: 64 });
    slots = readInventorySlots(root.root.value);
    expect(slots[1]).toMatchObject({ id: 'minecraft:stone', count: 64 });
    applyInventoryChange(root.root.value, { index: 0, clear: true });
    slots = readInventorySlots(root.root.value);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ index: 0, id: 'minecraft:stone' });
    expect(root.root.value.UUID).toEqual({ type: 4, value: BigInt('1234567890123456789') });
    expect(root.root.value.Health).toEqual({ type: 5, value: 20 });
  });

  it('rejects bad inventory edits', () => {
    const root = inventoryRoot();
    expect(() => applyInventoryChange(root.root.value, { index: 9, count: 2 })).toThrow(/slot/i);
    expect(() => applyInventoryChange(root.root.value, { index: 0 })).toThrow();
    expect(() => applyInventoryChange(root.root.value, { index: 0, count: 0 })).toThrow(/count/i);
    expect(() => applyInventoryChange(root.root.value, { index: 0, count: 65 })).toThrow(/count/i);
    expect(() => applyInventoryChange(root.root.value, { index: 0, itemId: 'bad id' })).toThrow(/item id/i);
  });
});

describe('player files: backup before write and delete', () => {
  it('picks the old or the new world layout', async () => {
    const serverDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-pd-layout-'));
    try {
      await fs.mkdir(path.join(serverDir, 'world', 'playerdata'), { recursive: true });
      expect((await resolvePlayerDataLayout(serverDir, 'world')).kind).toBe('legacy');
      await fs.mkdir(path.join(serverDir, 'world', 'players', 'data'), { recursive: true });
      const layout = await resolvePlayerDataLayout(serverDir, 'world');
      expect(layout.kind).toBe('players');
      expect(layout.dataDir).toBe(path.join(serverDir, 'world', 'players', 'data'));
    } finally {
      await fs.rm(serverDir, { recursive: true, force: true });
    }
  });

  it('copies the player file to a backup folder before the inventory is changed, and replaces the file atomically', async () => {
    const serverDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-pd-edit-'));
    try {
      const files = await writePlayerFixture(serverDir);
      const before = await fs.readFile(files.dataFile);
      const res = await editPlayerInventoryFile(serverDir, 'world', 'Alex', UUID, { index: 0, itemId: 'minecraft:emerald', count: 7 });
      expect(res.backupDir).toContain('noma-player-backups');
      const backups = await fs.readdir(res.backupDir);
      expect(backups).toEqual(['playerdata']);
      const backupFile = await fs.readFile(path.join(res.backupDir, 'playerdata', `${UUID}.dat`));
      expect(backupFile.equals(before)).toBe(true);
      // The real file now holds the edit and is a valid gzipped NBT file.
      const after = parseNbt(gunzipSync(await fs.readFile(files.dataFile)));
      expect(readInventorySlots(after.root.value)[0]).toMatchObject({ id: 'minecraft:emerald', count: 7 });
      expect(res.slots[0]).toMatchObject({ id: 'minecraft:emerald', count: 7 });
      // No temporary file is left behind.
      const dirFiles = await fs.readdir(path.dirname(files.dataFile));
      expect(dirFiles.filter((f) => f.includes('.tmp-'))).toEqual([]);
      // Reading again gives the same slots.
      expect((await readPlayerInventoryFile(serverDir, 'world', 'Alex', UUID)).slots[0]).toMatchObject({ id: 'minecraft:emerald', count: 7 });
    } finally {
      await fs.rm(serverDir, { recursive: true, force: true });
    }
  });

  it('does not change the file when the edit is invalid', async () => {
    const serverDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-pd-bad-'));
    try {
      const files = await writePlayerFixture(serverDir);
      const before = await fs.readFile(files.dataFile);
      await expect(editPlayerInventoryFile(serverDir, 'world', 'Alex', UUID, { index: 99, count: 2 })).rejects.toThrow(/slot/i);
      expect((await fs.readFile(files.dataFile)).equals(before)).toBe(true);
      await expect(fs.access(path.join(serverDir, 'noma-player-backups'))).rejects.toThrow();
    } finally {
      await fs.rm(serverDir, { recursive: true, force: true });
    }
  });

  it('backs up the player data, stats and advancements before deleting them', async () => {
    const serverDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-pd-del-'));
    try {
      const files = await writePlayerFixture(serverDir);
      const res = await deletePlayerDataFiles(serverDir, 'world', 'Alex', UUID);
      expect(res.backupDir).toContain('noma-player-backups');
      const backed = await fs.readdir(res.backupDir);
      expect(backed.sort()).toEqual(['advancements', 'playerdata', 'stats']);
      await expect(fs.access(path.join(res.backupDir, 'playerdata', `${UUID}.dat`))).resolves.toBeUndefined();
      await expect(fs.access(path.join(res.backupDir, 'stats', `${UUID}.json`))).resolves.toBeUndefined();
      await expect(fs.access(path.join(res.backupDir, 'advancements', `${UUID}.json`))).resolves.toBeUndefined();
      expect(res.deleted.sort()).toEqual(
        [
          `world/playerdata/${UUID}.dat`,
          `world/stats/${UUID}.json`,
          `world/advancements/${UUID}.json`,
        ].sort(),
      );
      await expect(fs.access(files.dataFile)).rejects.toThrow();
      await expect(fs.access(files.statsFile)).rejects.toThrow();
      await expect(fs.access(files.advFile)).rejects.toThrow();
    } finally {
      await fs.rm(serverDir, { recursive: true, force: true });
    }
  });

  it('reads and writes the new world/players layout of Minecraft 26.x', async () => {
    const serverDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-pd-new-'));
    try {
      const files = await writePlayerFixture(serverDir, 'players');
      const res = await editPlayerInventoryFile(serverDir, 'world', 'Alex', UUID, { index: 1, clear: true });
      expect(res.slots).toHaveLength(1);
      expect((await fs.readFile(files.dataFile)).length).toBeGreaterThan(0);
      const del = await deletePlayerDataFiles(serverDir, 'world', 'Alex', UUID);
      expect(del.deleted.sort()).toEqual(
        [
          `world/players/advancements/${UUID}.json`,
          `world/players/data/${UUID}.dat`,
          `world/players/stats/${UUID}.json`,
        ].sort(),
      );
    } finally {
      await fs.rm(serverDir, { recursive: true, force: true });
    }
  });
});
