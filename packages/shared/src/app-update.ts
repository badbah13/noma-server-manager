/**
 * Noma application update helpers. These are pure functions shared by the desktop main process
 * and its tests: version comparison, the local check interval and the GitHub release selection.
 * The app makes one plain request to the public GitHub Releases API: no account, no telemetry.
 */

export const GITHUB_UPDATE_REPO = 'badbah13/noma-server-manager';
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_UPDATE_REPO}/releases?per_page=20`;

export type AppUpdateInterval = 'daily' | '3days' | 'weekly' | '30days' | 'never';
export const DEFAULT_APP_UPDATE_INTERVAL: AppUpdateInterval = '3days';

export const APP_UPDATE_INTERVALS: Array<{ id: AppUpdateInterval; label: string; days: number | null }> = [
  { id: 'daily', label: 'Every day', days: 1 },
  { id: '3days', label: 'Every 3 days (default)', days: 3 },
  { id: 'weekly', label: 'Every week', days: 7 },
  { id: '30days', label: 'Every 30 days', days: 30 },
  { id: 'never', label: 'Never (manual only)', days: null },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Accepts only known interval ids; anything else falls back to the 3-day default. */
export function normalizeUpdateInterval(value: unknown): AppUpdateInterval {
  const found = APP_UPDATE_INTERVALS.find((i) => i.id === value);
  return found ? found.id : DEFAULT_APP_UPDATE_INTERVAL;
}

/** Milliseconds between automatic checks, or null when automatic checks are off. */
export function updateIntervalMs(interval: AppUpdateInterval): number | null {
  const found = APP_UPDATE_INTERVALS.find((i) => i.id === interval);
  if (!found || found.days === null) return null;
  return found.days * DAY_MS;
}

/** True when an automatic check is due. Never is always false; a missing time means "due now". */
export function isUpdateCheckDue(opts: { interval: AppUpdateInterval; lastCheckedAt: number | null; now: number }): boolean {
  const ms = updateIntervalMs(opts.interval);
  if (ms === null) return false;
  const last = opts.lastCheckedAt;
  if (last === null || !Number.isFinite(last) || last <= 0) return true;
  // A clock moved backwards must not stop checks until the clock catches up again.
  if (opts.now < last) return true;
  return opts.now - last >= ms;
}

export interface ParsedAppVersion {
  core: number[];
  prerelease: string[];
}

/**
 * Parses app release versions such as "1.0.4", "v1.0.4", "1.0.4-beta.1" or "1.0.4+build".
 * Build metadata is ignored. Returns null for anything that is not a version.
 */
export function parseAppVersion(input: string): ParsedAppVersion | null {
  if (typeof input !== 'string') return null;
  let text = input.trim().replace(/^v/i, '');
  if (!text) return null;
  const plus = text.indexOf('+');
  if (plus >= 0) text = text.slice(0, plus);
  const dash = text.indexOf('-');
  const coreRaw = dash >= 0 ? text.slice(0, dash) : text;
  const preRaw = dash >= 0 ? text.slice(dash + 1) : '';
  if (!/^\d+(?:\.\d+)*$/.test(coreRaw)) return null;
  const core = coreRaw.split('.').map(Number);
  if (core.some((n) => !Number.isSafeInteger(n))) return null;
  const prerelease = preRaw ? preRaw.split('.') : [];
  if (prerelease.some((p) => p === '')) return null;
  return { core, prerelease };
}

/** Compares two app versions numerically: 1.0.10 is newer than 1.0.9. Throws on invalid input. */
export function compareAppVersions(a: string, b: string): number {
  const pa = parseAppVersion(a);
  const pb = parseAppVersion(b);
  if (!pa || !pb) throw new Error(`Invalid app version: "${a}" / "${b}"`);
  const len = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < len; i++) {
    const da = pa.core[i] ?? 0;
    const db = pb.core[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  const A = pa.prerelease;
  const B = pb.prerelease;
  if (A.length === 0 && B.length === 0) return 0;
  // A release without a suffix is newer than a pre-release of the same version.
  if (A.length === 0) return 1;
  if (B.length === 0) return -1;
  const preLen = Math.max(A.length, B.length);
  for (let i = 0; i < preLen; i++) {
    const x = A[i];
    const y = B[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const dx = Number(x);
      const dy = Number(y);
      if (dx !== dy) return dx < dy ? -1 : 1;
    } else if (xn !== yn) {
      // Numeric identifiers have lower precedence than text identifiers (semver rule).
      return xn ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** True only when candidate is a valid version strictly newer than current. */
export function isNewerAppVersion(candidate: string, current: string): boolean {
  try {
    return compareAppVersions(candidate, current) > 0;
  } catch {
    return false;
  }
}

/** Only https GitHub pages and GitHub-hosted download URLs are opened. */
export function isTrustedReleaseUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'github.com' || host.endsWith('.github.com') || host === 'githubusercontent.com' || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

export interface AppUpdateAsset {
  name: string;
  url: string;
  sizeBytes: number | null;
}

export interface AppUpdateInfo {
  /** Version without the leading "v", for example "1.0.5". */
  version: string;
  title: string;
  notes: string;
  releaseUrl: string;
  publishedAt: string | null;
  assetName: string | null;
  downloadUrl: string | null;
  /** Size of the Setup exe in bytes when GitHub reports it. */
  downloadBytes?: number | null;
}

export interface GitHubReleaseAssetShape {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

export interface GitHubReleaseShape {
  tag_name?: unknown;
  name?: unknown;
  body?: unknown;
  html_url?: unknown;
  draft?: unknown;
  published_at?: unknown;
  assets?: unknown;
}

/** Picks the Windows installer (Setup .exe) for a release. Never picks the portable exe. */
export function selectWindowsSetupAsset(assets: unknown, version: string): AppUpdateAsset | null {
  if (!Array.isArray(assets)) return null;
  const versionLower = version.toLowerCase();
  const candidates: Array<AppUpdateAsset & { score: number }> = [];
  for (const raw of assets) {
    if (!raw || typeof raw !== 'object') continue;
    const a = raw as GitHubReleaseAssetShape;
    if (typeof a.name !== 'string' || !isTrustedReleaseUrl(a.browser_download_url)) continue;
    const name = a.name.trim();
    const lower = name.toLowerCase();
    if (!lower.endsWith('.exe')) continue;
    if (!lower.includes('setup')) continue;
    if (lower.includes('portable')) continue;
    const score = lower.includes(versionLower) ? 2 : 1;
    candidates.push({
      name,
      url: a.browser_download_url,
      sizeBytes: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : null,
      score,
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const best = candidates[0];
  return best ? { name: best.name, url: best.url, sizeBytes: best.sizeBytes } : null;
}

export function parseReleaseInfo(raw: unknown): AppUpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as GitHubReleaseShape;
  if (r.draft === true) return null;
  const tag = typeof r.tag_name === 'string' ? r.tag_name.trim() : '';
  if (!tag || !parseAppVersion(tag)) return null;
  if (!isTrustedReleaseUrl(r.html_url)) return null;
  const version = tag.replace(/^v/i, '');
  const title = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : `Noma Server Manager ${version}`;
  const notes = typeof r.body === 'string' ? r.body.trim() : '';
  const asset = selectWindowsSetupAsset(r.assets, version);
  return {
    version,
    title,
    notes,
    releaseUrl: r.html_url,
    publishedAt: typeof r.published_at === 'string' && r.published_at ? r.published_at : null,
    assetName: asset?.name ?? null,
    downloadUrl: asset?.url ?? null,
    downloadBytes: asset?.sizeBytes ?? null,
  };
}

/**
 * Picks the newest published release that is newer than the installed version.
 * Drafts are ignored. Returns null when nothing newer exists or the payload is not valid.
 */
export function selectLatestRelease(releases: unknown, currentVersion: string): AppUpdateInfo | null {
  if (!Array.isArray(releases)) return null;
  let best: AppUpdateInfo | null = null;
  for (const raw of releases) {
    const info = parseReleaseInfo(raw);
    if (!info) continue;
    if (!isNewerAppVersion(info.version, currentVersion)) continue;
    if (!best || compareAppVersions(info.version, best.version) > 0) best = info;
  }
  return best;
}

export type AppUpdateStatus = 'idle' | 'checking' | 'up_to_date' | 'available' | 'error';

export interface AppUpdateState {
  currentVersion: string;
  interval: AppUpdateInterval;
  /** Epoch ms of the last completed check, saved on this computer, or null. */
  lastCheckedAt: number | null;
  status: AppUpdateStatus;
  /** Newer release shown to the user, kept across restarts until a newer version is installed. */
  update: AppUpdateInfo | null;
  /** Small message for a failed manual check. Automatic failures stay quiet. */
  error: string | null;
}

export const UPDATE_MANUAL_ERROR = 'Could not check for updates. Check your internet connection and try again.';
