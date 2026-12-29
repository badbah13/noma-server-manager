import { describe, expect, it } from 'vitest';
import {
  REPAIR_APP_EXE_NAME,
  REPAIR_RELEASES_PAGE_URL,
  buildRepairInstallerArgs,
  buildRepairPlan,
  daemonRuntimeDir,
  isInsideUserData,
  normalizeRepairStatus,
  selectReleaseForVersion,
} from '../src/app-repair';

const asset = (name: string) => ({
  name,
  browser_download_url: `https://github.com/badbah13/noma-server-manager/releases/download/v1.0.4/${encodeURIComponent(name)}`,
  size: 1000,
});

const release = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  name: `Noma Server Manager ${tag.replace(/^v/, '')}`,
  body: 'Notes',
  html_url: `https://github.com/badbah13/noma-server-manager/releases/tag/${tag}`,
  draft: false,
  assets: [asset('Noma-Server-Manager-1.0.4-portable.exe'), asset('Noma Server Manager Setup 1.0.4.exe')],
  ...extra,
});

describe('repair release matching', () => {
  it('matches the release with the exact installed version, not the newest release', () => {
    const releases = [release('v1.0.5'), release('v1.0.4'), release('v1.0.3')];
    const picked = selectReleaseForVersion(releases, '1.0.4');
    expect(picked?.version).toBe('1.0.4');
    expect(picked?.downloadUrl).toContain('Setup');
    expect(picked?.downloadUrl).not.toContain('portable');
    expect(picked?.assetName).toBe('Noma Server Manager Setup 1.0.4.exe');
  });

  it('accepts the v prefix and ignores drafts', () => {
    expect(selectReleaseForVersion([release('v1.0.4')], '1.0.4')?.version).toBe('1.0.4');
    expect(selectReleaseForVersion([release('v1.0.4', { draft: true })], '1.0.4')).toBeNull();
  });

  it('does not match a different, pre-release, prefix or missing version', () => {
    const releases = [release('v1.0.4-beta.1'), release('v1.0.40'), release('v1.0.3'), release('v1.0.5')];
    expect(selectReleaseForVersion(releases, '1.0.4')).toBeNull();
    expect(selectReleaseForVersion([release('v1.0.4')], '1.0.41')).toBeNull();
    expect(selectReleaseForVersion(null, '1.0.4')).toBeNull();
    expect(selectReleaseForVersion({ message: 'rate limit' }, '1.0.4')).toBeNull();
  });

  it('returns a matching release even when it has no Setup exe, so the caller can explain it', () => {
    const picked = selectReleaseForVersion([release('v1.0.4', { assets: [asset('Noma-Server-Manager-1.0.4-portable.exe')] })], '1.0.4');
    expect(picked?.version).toBe('1.0.4');
    expect(picked?.downloadUrl).toBeNull();
  });

  it('offers the releases page', () => {
    expect(REPAIR_RELEASES_PAGE_URL).toBe('https://github.com/badbah13/noma-server-manager/releases');
  });
});

describe('repair safe-data rules', () => {
  const localAppData = 'C:\\Users\\Alex\\AppData\\Local';
  const dataDir = 'C:\\Users\\Alex\\AppData\\Roaming\\NomaServerManager';
  const installDir = 'C:\\Users\\Alex\\AppData\\Local\\Programs\\Noma Server Manager';

  it('keeps every repair staging file outside the user data folder and program folder', () => {
    const plan = buildRepairPlan({ localAppData, dataDir, installDir, version: '1.0.4' });
    for (const target of [plan.workDir, plan.repairDir, plan.installerPath, plan.helperPath, plan.statusPath]) {
      expect(isInsideUserData(dataDir, target)).toBe(false);
      expect(target.startsWith(plan.installDir)).toBe(false);
    }
    expect(plan.installerPath.endsWith('Noma-Server-Manager-Setup-1.0.4.exe')).toBe(true);
    expect(plan.appExe).toBe(`${installDir}\\${REPAIR_APP_EXE_NAME}`);
    expect(plan.appExe.startsWith(dataDir)).toBe(false);
  });

  it('refuses a plan when repair files would fall inside the user data folder', () => {
    expect(() => buildRepairPlan({ localAppData: dataDir, dataDir, installDir, version: '1.0.4' })).toThrow(/user data folder/);
    expect(() => buildRepairPlan({ localAppData, dataDir, installDir: `${dataDir}\\Program`, version: '1.0.4' })).toThrow(/user data folder/);
    expect(() => buildRepairPlan({ localAppData: `${dataDir}\\Tools`, dataDir, installDir, version: '1.0.4' })).toThrow(/user data folder/);
  });

  it('refuses a plan when staging would be inside the program folder', () => {
    expect(() => buildRepairPlan({ localAppData: installDir, dataDir, installDir, version: '1.0.4' })).toThrow(/program folder/);
  });

  it('rejects a bad version or relative paths', () => {
    expect(() => buildRepairPlan({ localAppData, dataDir, installDir, version: '../1.0.4' })).toThrow();
    expect(() => buildRepairPlan({ localAppData: 'relative', dataDir, installDir, version: '1.0.4' })).toThrow();
    expect(() => buildRepairInstallerArgs('relative')).toThrow();
  });

  it('passes only the silent install flags and the program folder to the installer', () => {
    const args = buildRepairInstallerArgs(installDir);
    expect(args.slice(0, 3)).toEqual(['/S', '--updated', '/currentuser']);
    expect(args[args.length - 1]).toBe(`/D=${installDir}`);
    expect(args.some((a) => a.toLowerCase().includes('nomaservermanager\\noma.db') || a.includes('Roaming'))).toBe(false);
    expect(args).not.toContain('--delete-app-data');
  });

  it('keeps the background service runtime outside the user data folder', () => {
    const runtime = daemonRuntimeDir(localAppData, '1.0.4');
    expect(isInsideUserData(dataDir, runtime)).toBe(false);
    expect(runtime.endsWith('NomaServerManagerRuntime\\runtime\\1.0.4')).toBe(true);
    expect(() => daemonRuntimeDir(localAppData, '..\\evil')).toThrow();
  });

  it('normalizes saved repair status for the reopened app', () => {
    expect(normalizeRepairStatus({ phase: 'done', message: 'Done.', error: null, updatedAt: 123 })).toEqual({ phase: 'done', message: 'Done.', error: null, updatedAt: 123 });
    expect(normalizeRepairStatus({ phase: 'error', message: 'Failed.', error: 'Exit code 2', updatedAt: 5 })?.error).toBe('Exit code 2');
    expect(normalizeRepairStatus({ phase: 'installing', message: 'Installing...', updatedAt: 1 })?.phase).toBe('installing');
    expect(normalizeRepairStatus({ phase: 'hacked', message: 'x', updatedAt: 1 })).toBeNull();
    expect(normalizeRepairStatus({ phase: 'done', message: '', updatedAt: 1 })).toBeNull();
    expect(normalizeRepairStatus('junk')).toBeNull();
  });
});
