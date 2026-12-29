import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LEGAL_VERSION } from '@noma/shared';
import {
  LEGAL_ACCEPTANCE_FILE,
  acceptLegalDocuments,
  getLegalGateState,
  readLegalAcceptance,
} from '../src/legal';

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFile(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, 'utf8');
}

async function snapshot(root: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files.set(path.relative(root, full), await fs.readFile(full));
    }
  };
  await walk(root);
  return files;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeExistingData(): Promise<string> {
  const dataDir = await tempDir('noma-legal-data-');
  await writeFile(path.join(dataDir, 'noma.db'), 'existing database bytes');
  await writeFile(path.join(dataDir, 'secrets.key'), 'existing secret key');
  await writeFile(path.join(dataDir, 'backups', 'srv_1', 'backup.zip'), 'backup bytes');
  await writeFile(path.join(dataDir, 'servers', 'srv_1', 'world', 'level.dat'), 'world bytes');
  await writeFile(path.join(dataDir, 'servers', 'srv_1', 'server.properties'), 'motd=Keep Me\n');
  await writeFile(path.join(dataDir, 'logs', 'application', 'noma.log'), 'log bytes');
  return dataDir;
}

describe('legal acceptance storage', () => {
  it('blocks an existing data folder until the current version is accepted', async () => {
    const dataDir = await makeExistingData();
    const state = getLegalGateState(dataDir);
    expect(state.needsAcceptance).toBe(true);
    expect(state.acceptedVersion).toBeNull();
    expect(readLegalAcceptance(dataDir)).toBeNull();
  });

  it('saves version and date in the data folder and keeps all existing data byte-for-byte unchanged', async () => {
    const dataDir = await makeExistingData();
    const before = await snapshot(dataDir);

    const record = acceptLegalDocuments(dataDir, LEGAL_VERSION, '2026-12-28T10:00:00.000Z');
    expect(record).toEqual({ version: LEGAL_VERSION, acceptedAt: '2026-12-28T10:00:00.000Z' });

    const state = getLegalGateState(dataDir);
    expect(state.needsAcceptance).toBe(false);
    expect(state.acceptedVersion).toBe(LEGAL_VERSION);
    expect(state.acceptedAt).toBe('2026-12-28T10:00:00.000Z');

    const file = path.join(dataDir, LEGAL_ACCEPTANCE_FILE);
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(record);
    const after = await snapshot(dataDir);
    for (const [relative, bytes] of before) {
      expect(after.get(relative)?.equals(bytes)).toBe(true);
    }
    expect([...after.keys()].filter((key) => !before.has(key))).toEqual([LEGAL_ACCEPTANCE_FILE]);
  });

  it('asks again when the stored document version is older', async () => {
    const dataDir = await makeExistingData();
    await writeFile(
      path.join(dataDir, LEGAL_ACCEPTANCE_FILE),
      JSON.stringify({ version: '0.9', acceptedAt: '2026-12-01T09:00:00.000Z' }),
    );
    const oldState = getLegalGateState(dataDir);
    expect(oldState.needsAcceptance).toBe(true);
    expect(oldState.acceptedVersion).toBe('0.9');
    expect(oldState.acceptedAt).toBe('2026-12-01T09:00:00.000Z');

    acceptLegalDocuments(dataDir, LEGAL_VERSION, '2026-12-28T10:00:00.000Z');
    expect(getLegalGateState(dataDir).needsAcceptance).toBe(false);
    expect(getLegalGateState(dataDir, '2.0').needsAcceptance).toBe(true);
  });

  it('treats a broken acceptance file as missing without touching other data', async () => {
    const dataDir = await makeExistingData();
    await writeFile(path.join(dataDir, LEGAL_ACCEPTANCE_FILE), '{broken');
    expect(getLegalGateState(dataDir).needsAcceptance).toBe(true);
    await fs.access(path.join(dataDir, 'noma.db'));
    await fs.access(path.join(dataDir, 'servers', 'srv_1', 'world', 'level.dat'));
  });
});
