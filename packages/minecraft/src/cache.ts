import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

/**
 * Small JSON cache used for version metadata. Memory first, optionally persisted to disk so
 * restarts do not hammer the public APIs.
 */
export class JsonCache {
  private memory = new Map<string, CacheEntry<unknown>>();
  private readonly dir: string | null;

  constructor(dir: string | null = null) {
    this.dir = dir;
  }

  private fileFor(key: string): string | null {
    if (!this.dir) return null;
    const hash = createHash('sha1').update(key).digest('hex');
    return path.join(this.dir, `${hash}.json`);
  }

  async get<T>(key: string): Promise<T | null> {
    const now = Date.now();
    const mem = this.memory.get(key);
    if (mem) {
      if (mem.expiresAt > now) return mem.value as T;
      this.memory.delete(key);
    }
    const file = this.fileFor(key);
    if (!file) return null;
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as CacheEntry<T>;
      if (parsed.expiresAt > now) {
        this.memory.set(key, parsed);
        return parsed.value;
      }
      await fs.rm(file, { force: true }).catch(() => undefined);
    } catch {
      // Miss or corrupt cache file: treat as a miss.
    }
    return null;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    const entry: CacheEntry<T> = { expiresAt: Date.now() + ttlMs, value };
    this.memory.set(key, entry);
    const file = this.fileFor(key);
    if (!file) return;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(entry), 'utf8');
      await fs.rename(tmp, file);
    } catch {
      // A cache that cannot be written must never break the app.
    }
  }

  async wrap<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== null) return cached;
    const value = await loader();
    await this.set(key, value, ttlMs);
    return value;
  }

  clear(): void {
    this.memory.clear();
  }
}

export const TTL = {
  minute: 60_000,
  tenMinutes: 10 * 60_000,
  hour: 60 * 60_000,
  sixHours: 6 * 60 * 60_000,
  day: 24 * 60 * 60_000,
};
