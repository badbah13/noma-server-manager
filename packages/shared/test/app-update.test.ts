import { describe, expect, it } from 'vitest';
import {
  APP_UPDATE_INTERVALS,
  DEFAULT_APP_UPDATE_INTERVAL,
  compareAppVersions,
  isNewerAppVersion,
  isTrustedReleaseUrl,
  isUpdateCheckDue,
  normalizeUpdateInterval,
  selectLatestRelease,
  selectWindowsSetupAsset,
  updateIntervalMs,
} from '../src/app-update';

const DAY = 24 * 60 * 60 * 1000;

describe('application version comparison', () => {
  it('compares parts as numbers, not text', () => {
    expect(compareAppVersions('1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compareAppVersions('1.0.9', '1.0.10')).toBeLessThan(0);
    expect(compareAppVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareAppVersions('2.0.0', '1.99.99')).toBeGreaterThan(0);
  });

  it('treats leading v and missing parts as equal versions', () => {
    expect(compareAppVersions('v1.0.4', '1.0.4')).toBe(0);
    expect(compareAppVersions('1.0', '1.0.0')).toBe(0);
    expect(compareAppVersions('1.0.4+build.7', '1.0.4')).toBe(0);
  });

  it('orders pre-releases before the final release', () => {
    expect(compareAppVersions('1.0.5', '1.0.5-beta.1')).toBeGreaterThan(0);
    expect(compareAppVersions('1.0.5-beta.1', '1.0.5')).toBeLessThan(0);
    expect(compareAppVersions('1.0.5-beta.2', '1.0.5-beta.1')).toBeGreaterThan(0);
    expect(compareAppVersions('1.0.5-beta.10', '1.0.5-beta.2')).toBeGreaterThan(0);
    expect(compareAppVersions('1.0.5-beta.1', '1.0.4')).toBeGreaterThan(0);
  });

  it('isNewerAppVersion rejects equal, older and invalid versions', () => {
    expect(isNewerAppVersion('1.0.4', '1.0.3')).toBe(true);
    expect(isNewerAppVersion('1.0.4', '1.0.4')).toBe(false);
    expect(isNewerAppVersion('1.0.3', '1.0.4')).toBe(false);
    expect(isNewerAppVersion('not-a-version', '1.0.4')).toBe(false);
    expect(() => compareAppVersions('banana', '1.0.4')).toThrow();
  });
});

describe('update interval logic', () => {
  it('defaults to every 3 days and accepts only known options', () => {
    expect(DEFAULT_APP_UPDATE_INTERVAL).toBe('3days');
    expect(APP_UPDATE_INTERVALS.map((i) => i.id)).toEqual(['daily', '3days', 'weekly', '30days', 'never']);
    expect(normalizeUpdateInterval('weekly')).toBe('weekly');
    expect(normalizeUpdateInterval('sometimes')).toBe('3days');
    expect(normalizeUpdateInterval(null)).toBe('3days');
    expect(normalizeUpdateInterval(undefined)).toBe('3days');
  });

  it('maps every option to the right delay', () => {
    expect(updateIntervalMs('daily')).toBe(DAY);
    expect(updateIntervalMs('3days')).toBe(3 * DAY);
    expect(updateIntervalMs('weekly')).toBe(7 * DAY);
    expect(updateIntervalMs('30days')).toBe(30 * DAY);
    expect(updateIntervalMs('never')).toBeNull();
  });

  it('checks when there is no saved time or the interval has passed', () => {
    const now = 1_700_000_000_000;
    expect(isUpdateCheckDue({ interval: '3days', lastCheckedAt: null, now })).toBe(true);
    expect(isUpdateCheckDue({ interval: '3days', lastCheckedAt: now - 3 * DAY + 1, now })).toBe(false);
    expect(isUpdateCheckDue({ interval: '3days', lastCheckedAt: now - 3 * DAY, now })).toBe(true);
    expect(isUpdateCheckDue({ interval: '3days', lastCheckedAt: now - 10 * DAY, now })).toBe(true);
    expect(isUpdateCheckDue({ interval: 'daily', lastCheckedAt: now - DAY, now })).toBe(true);
    expect(isUpdateCheckDue({ interval: 'weekly', lastCheckedAt: now - 6 * DAY, now })).toBe(false);
    expect(isUpdateCheckDue({ interval: '30days', lastCheckedAt: now - 29 * DAY, now })).toBe(false);
    expect(isUpdateCheckDue({ interval: '30days', lastCheckedAt: now - 30 * DAY, now })).toBe(true);
  });

  it('never checks automatically when set to Never, but still allows manual checks', () => {
    const now = 1_700_000_000_000;
    expect(isUpdateCheckDue({ interval: 'never', lastCheckedAt: null, now })).toBe(false);
    expect(isUpdateCheckDue({ interval: 'never', lastCheckedAt: now - 365 * DAY, now })).toBe(false);
  });

  it('checks again when the clock moved backwards', () => {
    const now = 1_700_000_000_000;
    expect(isUpdateCheckDue({ interval: '3days', lastCheckedAt: now + DAY, now })).toBe(true);
  });
});

describe('GitHub release selection', () => {
  const asset = (name: string) => ({ name, browser_download_url: `https://github.com/badbah13/noma-server-manager/releases/download/v1.0.5/${encodeURIComponent(name)}`, size: 1000 });
  const release = (tag: string, extra: Record<string, unknown> = {}) => ({
    tag_name: tag,
    name: `Noma Server Manager ${tag.replace(/^v/, '')}`,
    body: 'Bug fixes.',
    html_url: `https://github.com/badbah13/noma-server-manager/releases/tag/${tag}`,
    draft: false,
    published_at: '2026-12-01T10:00:00Z',
    assets: [asset('Noma-Server-Manager-1.0.5-portable.exe'), asset('Noma Server Manager Setup 1.0.5.exe')],
    ...extra,
  });

  it('ignores drafts and releases that are not newer than the installed version', () => {
    const releases = [
      release('v1.0.4', { draft: true }),
      release('v1.0.3'),
      release('v1.0.4'),
      release('v9.9.9', { draft: true }),
    ];
    expect(selectLatestRelease(releases, '1.0.4')).toBeNull();
  });

  it('picks the highest newer release with numeric comparison', () => {
    const releases = [release('v1.0.9'), release('v1.0.10'), release('v1.0.8')];
    const picked = selectLatestRelease(releases, '1.0.9');
    expect(picked?.version).toBe('1.0.10');
    expect(picked?.title).toBe('Noma Server Manager 1.0.10');
    expect(picked?.notes).toBe('Bug fixes.');
  });

  it('selects the Windows Setup exe and never the portable exe', () => {
    const picked = selectLatestRelease([release('v1.0.5')], '1.0.4');
    expect(picked?.downloadUrl).toContain('Setup');
    expect(picked?.downloadUrl).not.toContain('portable');
    expect(picked?.assetName).toBe('Noma Server Manager Setup 1.0.5.exe');
    expect(picked?.releaseUrl).toBe('https://github.com/badbah13/noma-server-manager/releases/tag/v1.0.5');
  });

  it('keeps the release page when there is no Setup exe', () => {
    const picked = selectLatestRelease([release('v1.0.5', { assets: [asset('Noma-Server-Manager-1.0.5-portable.exe')] })], '1.0.4');
    expect(picked?.downloadUrl).toBeNull();
    expect(picked?.assetName).toBeNull();
    expect(picked?.releaseUrl).toContain('/releases/tag/v1.0.5');
  });

  it('rejects untrusted URLs and malformed payloads', () => {
    expect(isTrustedReleaseUrl('https://github.com/badbah13/noma-server-manager/releases/tag/v1.0.5')).toBe(true);
    expect(isTrustedReleaseUrl('https://objects.githubusercontent.com/file')).toBe(true);
    expect(isTrustedReleaseUrl('http://github.com/file')).toBe(false);
    expect(isTrustedReleaseUrl('https://github.com.evil.example/file')).toBe(false);
    expect(isTrustedReleaseUrl('javascript:alert(1)')).toBe(false);
    expect(selectLatestRelease([release('v1.0.5', { html_url: 'https://evil.example/release' })], '1.0.4')).toBeNull();
    expect(selectLatestRelease({ message: 'rate limited' }, '1.0.4')).toBeNull();
    expect(selectLatestRelease(null, '1.0.4')).toBeNull();
  });

  it('picks only a valid setup asset', () => {
    expect(selectWindowsSetupAsset([{ name: 'setup.exe', browser_download_url: 'http://github.com/setup.exe' }], '1.0.5')).toBeNull();
    expect(selectWindowsSetupAsset([{ name: 'notes.txt', browser_download_url: 'https://github.com/notes.txt' }], '1.0.5')).toBeNull();
    const picked = selectWindowsSetupAsset(
      [
        { name: 'Noma Server Manager Setup 1.0.5.exe', browser_download_url: 'https://github.com/a/setup-1.0.5.exe' },
        { name: 'Noma Server Manager Setup 1.0.4.exe', browser_download_url: 'https://github.com/a/setup-1.0.4.exe' },
      ],
      '1.0.5',
    );
    expect(picked?.name).toBe('Noma Server Manager Setup 1.0.5.exe');
  });
});
