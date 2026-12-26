import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { ServerManager } from '../src/server-manager';
import { startRemoteServer, type RemoteServerHandle } from '../src/remote-server';
import { parseNbt, writeNbt, readInventorySlots } from '@noma/minecraft';
import { createTempDir, getFreePort, repoRoot } from './helpers';

const wasmPath = path.join(repoRoot, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
const PASSCODE = '135790';
const UUID = '22222222-2222-2222-2222-222222222222';

describe('Remote player action endpoints', () => {
  let manager: ServerManager;
  let handle: RemoteServerHandle;
  let dataDir: string;
  let serverDir: string;
  let serverId: string;
  let url: string;

  async function post(pathname: string, body: Record<string, unknown>) {
    const res = await fetch(`${url}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  }

  beforeAll(async () => {
    dataDir = await createTempDir('noma-player-api-');
    manager = await ServerManager.create({
      dataDir,
      wasmPath,
      skipScheduler: true,
      appVersion: 'test',
      externalAccess: { autoRefreshPublicIp: false },
    });
    manager.updateSettings({ remoteEnabled: true, remotePasscode: PASSCODE });
    serverDir = path.join(await createTempDir('noma-player-server-'), 'server');
    await fs.mkdir(serverDir, { recursive: true });
    const server = await manager.createServer({
      name: 'Test Server',
      type: 'bedrock',
      mcVersion: '1.21.0',
      dir: serverDir,
      javaPath: '',
      memoryMb: 512,
      port: await getFreePort(),
      eulaAccepted: true,
    });
    serverId = server.id;
    await fs.mkdir(path.join(serverDir, 'world', 'playerdata'), { recursive: true });
    await fs.writeFile(path.join(serverDir, 'server.properties'), 'level-name=world\n');
    await fs.writeFile(
      path.join(serverDir, 'usercache.json'),
      JSON.stringify([{ name: 'Alex', uuid: UUID, expiresOn: '2030-01-01 00:00:00 +0000' }]),
    );
    await fs.writeFile(path.join(serverDir, 'whitelist.json'), '[]');
    await fs.writeFile(path.join(serverDir, 'ops.json'), '[]');
    await fs.writeFile(path.join(serverDir, 'banned-players.json'), '[]');
    // Test fixture: a fake player file in the test's own temporary server folder.
    const root = {
      name: '',
      root: {
        type: 10 as const,
        value: {
          Inventory: {
            type: 9 as const,
            itemType: 10,
            value: [
              {
                type: 10 as const,
                value: {
                  Slot: { type: 1 as const, value: 0 },
                  id: { type: 8 as const, value: 'minecraft:diamond' },
                  count: { type: 3 as const, value: 2 },
                },
              },
            ],
          },
        },
      },
    };
    await fs.writeFile(path.join(serverDir, 'world', 'playerdata', `${UUID}.dat`), gzipSync(writeNbt(root)));
    handle = await startRemoteServer(manager, { host: '127.0.0.1', port: await getFreePort() });
    url = handle.url;
  });

  afterAll(async () => {
    await handle?.close();
    await manager?.shutdown();
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(path.dirname(serverDir), { recursive: true, force: true }).catch(() => undefined);
  });

  it('needs the passcode for the new player endpoints', async () => {
    const res = await post(`/remote/servers/${serverId}/players/delete`, { name: 'Alex', confirm: true, passcode: '000000' });
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('WRONG_PASSCODE');
  });

  it('reads inventory slots from the player NBT file', async () => {
    const res = await post(`/remote/servers/${serverId}/players/inventory`, { name: 'Alex', passcode: PASSCODE });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.running).toBe(false);
    expect(res.json.slots).toEqual([{ index: 0, slot: 0, id: 'minecraft:diamond', count: 2, name: null }]);
  });

  it('edits the inventory after a backup and reports the backup path', async () => {
    const res = await post(`/remote/servers/${serverId}/players/inventory/edit`, {
      name: 'Alex',
      index: 0,
      itemId: 'minecraft:golden_apple',
      count: 5,
      passcode: PASSCODE,
    });
    expect(res.status).toBe(200);
    expect(res.json.slots).toEqual([{ index: 0, slot: 0, id: 'minecraft:golden_apple', count: 5, name: null }]);
    expect(res.json.backupDir).toContain('noma-player-backups');
    await expect(fs.access(path.join(res.json.backupDir, 'playerdata', `${UUID}.dat`))).resolves.toBeUndefined();
    const onDisk = parseNbt((await import('node:zlib')).gunzipSync(await fs.readFile(path.join(serverDir, 'world', 'playerdata', `${UUID}.dat`))));
    expect(readInventorySlots(onDisk.root.value)[0]).toMatchObject({ id: 'minecraft:golden_apple', count: 5 });
  });

  it('refuses to delete player data without confirm=true', async () => {
    const res = await post(`/remote/servers/${serverId}/players/delete`, { name: 'Alex', passcode: PASSCODE });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toMatch(/cannot be undone/i);
    await expect(fs.access(path.join(serverDir, 'world', 'playerdata', `${UUID}.dat`))).resolves.toBeUndefined();
  });

  it('deletes player data with confirm=true, backs it up first, and reports the backup folder', async () => {
    const res = await post(`/remote/servers/${serverId}/players/delete`, { name: 'Alex', confirm: true, passcode: PASSCODE });
    expect(res.status).toBe(200);
    expect(res.json.backupDir).toContain('noma-player-backups');
    await expect(fs.access(path.join(res.json.backupDir, 'playerdata', `${UUID}.dat`))).resolves.toBeUndefined();
    await expect(fs.access(path.join(serverDir, 'world', 'playerdata', `${UUID}.dat`))).rejects.toThrow();
  });

  it('validates command inputs before sending anything', async () => {
    const res = await post(`/remote/servers/${serverId}/players/action`, { name: 'Alex', action: 'give', item: 'bad item', passcode: PASSCODE });
    expect(res.status).toBe(400);
    const notRunning = await post(`/remote/servers/${serverId}/players/action`, { name: 'Alex', action: 'ban', passcode: PASSCODE });
    expect(notRunning.status).toBe(409);
    expect(notRunning.json.error.message).toMatch(/start the server/i);
  });
});
