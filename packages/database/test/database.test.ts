import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Database, MIGRATIONS, runMigrations } from '../src/index';

const wasmPath = path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
const dirs: string[] = [];

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'noma-db-test-'));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
});

describe('SQLite database layer (sql.js)', () => {
  it('creates the schema with migrations and persists data across reopens', async () => {
    const dir = await tmpDir();
    const file = path.join(dir, 'noma.db');
    const db = await Database.open(file, { wasmPath });
    const first = runMigrations(db);
    expect(first.applied).toEqual(MIGRATIONS.map((m) => m.id));
    expect(first.current).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.id);

    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['test.key', 'test-value']);
    db.run('INSERT INTO servers (id, name, type, mc_version, dir, java_path, memory_mb, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      'srv_test', 'Test', 'paper', '1.21.11', '/tmp/server', '/usr/bin/java', 2048, 'now', 'now',
    ]);
    await db.flush();
    await db.close();

    const reopened = await Database.open(file, { wasmPath });
    const second = runMigrations(reopened);
    expect(second.applied).toEqual([]);
    expect(second.current).toBe(first.current);
    const row = reopened.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', ['test.key']);
    expect(row?.value).toBe('test-value');
    const server = reopened.get<{ name: string }>('SELECT name FROM servers WHERE id = ?', ['srv_test']);
    expect(server?.name).toBe('Test');
    // Migration 2 added the user_id column to notifications.
    const cols = reopened.all<{ name: string }>("PRAGMA table_info('notifications')").map((c) => c.name);
    expect(cols).toContain('user_id');
    await reopened.close();
  });

  it('upgrades a version 1 database without losing data', async () => {
    const dir = await tmpDir();
    const file = path.join(dir, 'old.db');
    const db = await Database.open(file, { wasmPath });
    db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);');
    db.exec(MIGRATIONS[0]!.sql);
    db.run('INSERT INTO schema_migrations (id, name, applied_at) VALUES (1, ?, ?)', [MIGRATIONS[0]!.name, '2026-01-01T00:00:00.000Z']);
    db.run('INSERT INTO activity_logs (id, type, message, created_at) VALUES (?, ?, ?, ?)', ['act_1', 'test', 'kept through upgrade', '2026-01-01T00:00:00.000Z']);
    db.run('INSERT INTO notifications (id, type, title, created_at) VALUES (?, ?, ?, ?)', ['ntf_1', 'backup', 'old notification', '2026-01-01T00:00:00.000Z']);
    await db.flush();
    await db.close();

    const upgraded = await Database.open(file, { wasmPath });
    const result = runMigrations(upgraded);
    expect(result.applied).toEqual(MIGRATIONS.slice(1).map((m) => m.id));
    const activity = upgraded.get<{ message: string }>('SELECT message FROM activity_logs WHERE id = ?', ['act_1']);
    expect(activity?.message).toBe('kept through upgrade');
    const ntf = upgraded.get<{ title: string; user_id: string | null }>('SELECT title, user_id FROM notifications WHERE id = ?', ['ntf_1']);
    expect(ntf?.title).toBe('old notification');
    expect(ntf?.user_id).toBeNull();
    await upgraded.close();
  });

  it('rolls back failed transactions', async () => {
    const dir = await tmpDir();
    const db = await Database.open(path.join(dir, 'tx.db'), { wasmPath });
    runMigrations(db);
    expect(() => {
      db.transaction(() => {
        db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['a', '1']);
        throw new Error('boom');
      });
    }).toThrow('boom');
    expect(db.get('SELECT value FROM settings WHERE key = ?', ['a'])).toBeNull();
    await db.close();
  });

  it('reports a clear error for a corrupt database file', async () => {
    const dir = await tmpDir();
    const file = path.join(dir, 'corrupt.db');
    await fs.writeFile(file, Buffer.from('this is not a sqlite database at all, just garbage bytes'.repeat(20)));
    await expect(Database.open(file, { wasmPath })).rejects.toMatchObject({ code: 'DATABASE_CORRUPT' });
  });

  it('reports a clear error when the wasm engine file is missing', async () => {
    const dir = await tmpDir();
    await expect(Database.open(path.join(dir, 'x.db'), { wasmPath: path.join(dir, 'missing.wasm') })).rejects.toMatchObject({ code: 'DEPENDENCY_MISSING' });
  });
});
