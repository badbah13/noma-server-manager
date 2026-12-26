import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import initSqlJs, { type SqlJsDatabase, type SqlJsStatic, type SqlValue } from 'sql.js';
import { NomaError } from '@noma/shared';

const sqlCache = new Map<string, Promise<SqlJsStatic>>();
const SQLITE_HEADER = 'SQLite format 3\0';

/** Finds sql-wasm.wasm next to the bundle or in node_modules (development). */
export function resolveSqlWasmPath(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.NOMA_SQL_WASM) return process.env.NOMA_SQL_WASM;
  const candidates = [
    path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'),
    path.join(process.cwd(), 'sql-wasm.wasm'),
  ];
  try {
    const req = createRequire(path.join(process.cwd(), 'package.json'));
    candidates.unshift(req.resolve('sql.js/dist/sql-wasm.wasm'));
  } catch {
    // ignore resolution failures and try plain paths
  }
  return candidates[0]!;
}

function findActualWasm(explicit?: string): string {
  const wanted = resolveSqlWasmPath(explicit);
  return wanted;
}

async function loadSqlJs(wasmPath: string): Promise<SqlJsStatic> {
  const resolved = path.resolve(wasmPath);
  try {
    await fs.access(resolved);
  } catch {
    sqlCache.delete(resolved);
    throw new NomaError('DEPENDENCY_MISSING', 'The database engine file (sql-wasm.wasm) is missing.', {
      hint: 'Reinstall the application. If you run from source, run "npm install" first.',
      details: `Expected: ${resolved}`,
    });
  }
  let pending = sqlCache.get(resolved);
  if (!pending) {
    pending = initSqlJs({ locateFile: () => resolved }).catch((e) => {
      sqlCache.delete(resolved);
      throw new NomaError('DEPENDENCY_MISSING', 'The database engine file (sql-wasm.wasm) could not be loaded.', {
        hint: 'Reinstall the application. If you run from source, run "npm install" first.',
        details: e instanceof Error ? e.message : String(e),
      });
    });
    sqlCache.set(resolved, pending);
  }
  return pending;
}

export type SqlParams = SqlValue[];

/**
 * Small typed wrapper around sql.js (SQLite compiled to WebAssembly). It needs no native modules,
 * so the same database code runs in Electron, the CLI and plain Node.
 * Every write is persisted to disk atomically (temp file + rename).
 */
export class Database {
  private readonly db: SqlJsDatabase;
  private readonly filePath: string;
  private saveTimer: NodeJS.Timeout | null = null;
  private saveChain: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly saveDelayMs: number;

  private constructor(db: SqlJsDatabase, filePath: string, saveDelayMs: number) {
    this.db = db;
    this.filePath = filePath;
    this.saveDelayMs = saveDelayMs;
  }

  static async open(filePath: string, options: { wasmPath?: string; saveDelayMs?: number } = {}): Promise<Database> {
    const wasm = findActualWasm(options.wasmPath);
    const SQL = await loadSqlJs(wasm);
    let bytes: Uint8Array | null = null;
    try {
      const existing = await fs.readFile(filePath);
      if (existing.length > 0) {
        if (existing.length < 100 || existing.subarray(0, 16).toString('latin1') !== SQLITE_HEADER) {
          throw new NomaError('DATABASE_CORRUPT', 'The database file is not a valid SQLite database.', {
            hint: `Keep a copy of ${filePath} and restore it from a backup, or move it away to start with a new database.`,
            details: `Unexpected file header (${existing.length} bytes).`,
          });
        }
        bytes = new Uint8Array(existing);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    let db: SqlJsDatabase;
    try {
      db = bytes ? new SQL.Database(bytes) : new SQL.Database();
    } catch (e) {
      throw new NomaError('DATABASE_CORRUPT', 'The database file could not be opened.', {
        hint: `Keep a copy of ${filePath} and restore it from a backup, or move it away to start with a new database.`,
        details: e instanceof Error ? e.message : String(e),
      });
    }
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const instance = new Database(db, path.resolve(filePath), options.saveDelayMs ?? 60);
    if (!bytes) instance.markDirty();
    return instance;
  }

  /** Runs one or more statements without returning rows (used for migrations). */
  exec(sql: string): void {
    this.db.exec(sql);
    this.markDirty();
  }

  run(sql: string, params: SqlParams = []): { changes: number } {
    this.db.run(sql, params);
    this.markDirty();
    return { changes: this.db.getRowsModified() };
  }

  all<T = Record<string, SqlValue>>(sql: string, params: SqlParams = []): T[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows: T[] = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as unknown as T);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  get<T = Record<string, SqlValue>>(sql: string, params: SqlParams = []): T | null {
    const rows = this.all<T>(sql, params);
    return rows.length > 0 ? rows[0]! : null;
  }

  /** Runs a function inside a transaction. Rolls back when it throws. */
  transaction<T>(fn: () => T): T {
    this.db.run('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.run('COMMIT');
      this.markDirty();
      return result;
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore rollback failures
      }
      throw e;
    }
  }

  private markDirty(): void {
    if (this.closed) return;
    if (this.saveDelayMs <= 0) {
      void this.persist();
      return;
    }
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.persist();
    }, this.saveDelayMs);
    this.saveTimer.unref?.();
  }

  /** Writes the current database to disk atomically. */
  persist(): Promise<void> {
    this.saveChain = this.saveChain.then(async () => {
      if (this.closed && this.saveChain === undefined) return;
      const data = this.db.export();
      const tmp = `${this.filePath}.tmp-${process.pid}`;
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, this.filePath);
    }).catch((e) => {
      // Keep the chain usable; report the error to the caller of the next persist/flush.
      this.lastPersistError = e;
    });
    return this.saveChain;
  }

  lastPersistError: unknown = null;

  /** Persists immediately and waits for pending writes. */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.persist();
    if (this.lastPersistError) {
      const err = this.lastPersistError;
      this.lastPersistError = null;
      throw err;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.persist();
    this.closed = true;
    this.db.close();
  }
}
