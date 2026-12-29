import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DATA_DELETE_KEEP_NOTE,
  DATA_DELETE_PROTECTED_MESSAGE,
  DATA_DELETE_SERVER_WARNING,
  buildDataDeletePlan,
  expectedDataDeleteConfirmation,
  isSafeDataDeleteTarget,
  normalizeUninstallDataChoice,
} from '../src/app-data';
import { isPathInside } from '../src/paths';

const root = path.join(os.tmpdir(), 'noma-app-data-test');
const dataDir = path.join(root, 'Roaming', 'NomaServerManager');
const localAppData = path.join(root, 'Local');

describe('uninstall keep-default rule', () => {
  it('keeps data when the choice is missing, unknown or keep, and deletes only for an explicit delete', () => {
    for (const value of [undefined, null, '', 'keep', 'KEEP', 'remove', 'delete-all', true, false, 0, 1, {}, []]) {
      expect(normalizeUninstallDataChoice(value)).toBe('keep');
    }
    expect(normalizeUninstallDataChoice('delete')).toBe('delete');
    expect(normalizeUninstallDataChoice('DELETE')).toBe('delete');
    expect(normalizeUninstallDataChoice('  Delete  ')).toBe('delete');
  });

  it('expects the typed confirmation word for each in-app action', () => {
    expect(expectedDataDeleteConfirmation('reset')).toBe('RESET');
    expect(expectedDataDeleteConfirmation('delete-all')).toBe('DELETE');
  });
});

describe('data delete plan', () => {
  it('resets only Noma folders inside the data folder, including backups, servers, runtimes, logs and cache', () => {
    const plan = buildDataDeletePlan({ scope: 'reset', dataDir, localAppData });
    expect(plan.scope).toBe('reset');
    expect(plan.runtimeDir).toBeNull();
    expect(plan.targets.map((t) => t.id)).toEqual(['data', 'backups', 'servers', 'runtimes', 'logs', 'cache']);
    expect(plan.targets.map((t) => t.path)).toEqual([
      dataDir,
      path.join(dataDir, 'backups'),
      path.join(dataDir, 'servers'),
      path.join(dataDir, 'runtimes'),
      path.join(dataDir, 'logs'),
      path.join(dataDir, 'cache'),
    ]);
    for (const target of plan.targets) {
      expect(isPathInside(dataDir, target.path)).toBe(true);
    }
    expect(plan.targets.some((t) => t.path === path.join(localAppData, 'NomaServerManagerRuntime'))).toBe(false);
    expect(plan.targets.some((t) => t.path.includes('noma-updater'))).toBe(false);
  });

  it('deletes all Noma data and also removes Fix app tools and update downloads', () => {
    const plan = buildDataDeletePlan({ scope: 'delete-all', dataDir, localAppData });
    expect(plan.scope).toBe('delete-all');
    expect(plan.runtimeDir).toBe(path.join(localAppData, 'NomaServerManagerRuntime'));
    expect(plan.targets.map((t) => t.path)).toEqual([
      dataDir,
      path.join(dataDir, 'backups'),
      path.join(dataDir, 'servers'),
      path.join(dataDir, 'runtimes'),
      path.join(dataDir, 'logs'),
      path.join(dataDir, 'cache'),
      path.join(localAppData, 'NomaServerManagerRuntime'),
      path.join(localAppData, 'noma-updater'),
      path.join(localAppData, '@nomadesktop-updater'),
    ]);
  });

  it('keeps the plain warning, keep note and only user-selected folders outside Noma', () => {
    const plan = buildDataDeletePlan({ scope: 'delete-all', dataDir, localAppData });
    expect(plan.warning).toBe(DATA_DELETE_SERVER_WARNING);
    expect(plan.warning).toContain('Stop any running Minecraft server');
    expect(plan.warning).toContain('World files');
    expect(plan.keepNote).toBe(DATA_DELETE_KEEP_NOTE);
    expect(plan.keepNote).toContain('Minecraft launcher');
    expect(plan.keepNote).toContain('instances');
    const outside = path.join(root, 'Outside', 'Minecraft Launcher', 'instances');
    for (const target of plan.targets) {
      expect(isPathInside(outside, target.path)).toBe(false);
      expect(isPathInside(target.path, outside)).toBe(false);
    }
  });

  it('refuses relative paths, drive roots, overlapping roots and paths outside the plan', () => {
    expect(() => buildDataDeletePlan({ scope: 'reset', dataDir: 'relative\\NomaServerManager' })).toThrow();
    expect(() => buildDataDeletePlan({ scope: 'reset', dataDir: path.parse(path.resolve(dataDir)).root })).toThrow();
    expect(() => buildDataDeletePlan({ scope: 'delete-all', dataDir })).toThrow();
    expect(() => buildDataDeletePlan({ scope: 'delete-all', dataDir, localAppData: 'relative' })).toThrow();
    expect(() => buildDataDeletePlan({ scope: 'delete-all', dataDir, localAppData: dataDir })).toThrow(DATA_DELETE_PROTECTED_MESSAGE);
    expect(() => buildDataDeletePlan({ scope: 'delete-all', dataDir, localAppData: path.join(dataDir, 'Local') })).toThrow(DATA_DELETE_PROTECTED_MESSAGE);

    const plan = buildDataDeletePlan({ scope: 'delete-all', dataDir, localAppData });
    for (const target of plan.targets) {
      expect(isSafeDataDeleteTarget(plan, target.path)).toBe(true);
    }
    expect(isSafeDataDeleteTarget(plan, path.join(root, 'Outside'))).toBe(false);
    expect(isSafeDataDeleteTarget(plan, path.resolve(localAppData, '..'))).toBe(false);
    expect(isSafeDataDeleteTarget(plan, 'relative')).toBe(false);
    expect(isSafeDataDeleteTarget(plan, path.parse(path.resolve(dataDir)).root)).toBe(false);
  });
});
