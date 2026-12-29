import { shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  GITHUB_RELEASES_API,
  UPDATE_MANUAL_ERROR,
  isNewerAppVersion,
  isTrustedReleaseUrl,
  isUpdateCheckDue,
  normalizeUpdateInterval,
  selectLatestRelease,
  DEFAULT_APP_UPDATE_INTERVAL,
  type AppUpdateInfo,
  type AppUpdateInterval,
  type AppUpdateState,
  type AppUpdateStatus,
} from '@noma/shared';

const TICK_MS = 60_000;
const REQUEST_TIMEOUT_MS = 12_000;

interface StoredUpdateData {
  interval: AppUpdateInterval;
  lastCheckedAt: number | null;
  update: AppUpdateInfo | null;
}

interface UpdateWindow {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

interface AppUpdaterOptions {
  dataDir: string;
  currentVersion: string;
  getWindow: () => UpdateWindow | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

function sanitizeStoredUpdate(value: unknown, currentVersion: string): AppUpdateInfo | null {
  if (!value || typeof value !== 'object') return null;
  const u = value as Record<string, unknown>;
  if (typeof u.version !== 'string' || typeof u.title !== 'string' || typeof u.notes !== 'string') return null;
  if (!isTrustedReleaseUrl(u.releaseUrl)) return null;
  if (!isNewerAppVersion(u.version, currentVersion)) return null;
  const downloadUrl = isTrustedReleaseUrl(u.downloadUrl) ? u.downloadUrl : null;
  return {
    version: u.version,
    title: u.title,
    notes: u.notes,
    releaseUrl: u.releaseUrl,
    publishedAt: typeof u.publishedAt === 'string' ? u.publishedAt : null,
    assetName: downloadUrl && typeof u.assetName === 'string' ? u.assetName : null,
    downloadUrl,
  };
}

/**
 * Checks GitHub Releases for a newer Noma version on a local schedule.
 * All state (interval, last check time, found update) is kept in a small JSON file in the
 * data folder. One plain HTTPS request per check; no account, no telemetry. The check never
 * installs or downloads anything by itself: the user clicks the download button.
 */
export class AppUpdater {
  private readonly opts: AppUpdaterOptions;
  private readonly file: string;
  private data: StoredUpdateData;
  private status: AppUpdateStatus;
  private error: string | null = null;
  private lastGoodStatus: 'idle' | 'up_to_date' = 'idle';
  private checking = false;
  private inFlight: Promise<AppUpdateState> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: AppUpdaterOptions) {
    this.opts = opts;
    this.file = path.join(opts.dataDir, 'app-update.json');
    this.data = this.load();
    this.status = this.data.update ? 'available' : 'idle';
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private load(): StoredUpdateData {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      const last = parsed.lastCheckedAt;
      return {
        interval: normalizeUpdateInterval(parsed.interval),
        lastCheckedAt: typeof last === 'number' && Number.isFinite(last) && last > 0 ? last : null,
        update: sanitizeStoredUpdate(parsed.update, this.opts.currentVersion),
      };
    } catch {
      return { interval: DEFAULT_APP_UPDATE_INTERVAL, lastCheckedAt: null, update: null };
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch {
      // The update timer must never break the app.
    }
  }

  getState(): AppUpdateState {
    return {
      currentVersion: this.opts.currentVersion,
      interval: this.data.interval,
      lastCheckedAt: this.data.lastCheckedAt,
      status: this.checking ? 'checking' : this.status,
      update: this.data.update,
      error: this.error,
    };
  }

  private broadcast(): void {
    try {
      const win = this.opts.getWindow();
      if (!win || win.isDestroyed()) return;
      win.webContents.send('noma:update-state', this.getState());
    } catch {
      // Renderer may be closing.
    }
  }

  /** Starts the non-blocking start-up check and the local minute tick for long-running sessions. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.maybeAutoCheck();
    }, TICK_MS);
    this.timer.unref?.();
    void this.maybeAutoCheck();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async maybeAutoCheck(): Promise<void> {
    if (this.checking) return;
    if (!isUpdateCheckDue({ interval: this.data.interval, lastCheckedAt: this.data.lastCheckedAt, now: this.now() })) return;
    await this.performCheck(false);
  }

  async setUpdateInterval(value: unknown): Promise<AppUpdateState> {
    this.data.interval = normalizeUpdateInterval(value);
    this.save();
    // An automatic setting is due right away only when the timer has not run recently.
    if (this.data.interval !== 'never' && !this.checking) void this.maybeAutoCheck();
    this.broadcast();
    return this.getState();
  }

  /** Manual check: always runs, even when automatic checks are set to Never. */
  async checkNow(): Promise<AppUpdateState> {
    if (this.inFlight) return this.inFlight;
    return this.performCheck(true);
  }

  private async fetchReleases(): Promise<unknown> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const res = await fetchImpl(GITHUB_RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Noma-Server-Manager/${this.opts.currentVersion}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
    return res.json();
  }

  private async performCheck(manual: boolean): Promise<AppUpdateState> {
    if (this.checking && this.inFlight) return this.inFlight;
    const run = (async (): Promise<AppUpdateState> => {
      this.checking = true;
      if (manual) this.error = null;
      this.status = 'checking';
      this.broadcast();
      try {
        const releases = await this.fetchReleases();
        const found = selectLatestRelease(releases, this.opts.currentVersion);
        this.data.update = found;
        this.status = found ? 'available' : 'up_to_date';
        if (!found) this.lastGoodStatus = 'up_to_date';
        this.error = null;
      } catch {
        // Automatic failures stay quiet and retry on the next scheduled check.
        if (manual) {
          this.status = 'error';
          this.error = UPDATE_MANUAL_ERROR;
        } else {
          this.status = this.data.update ? 'available' : this.lastGoodStatus;
          this.error = null;
        }
      } finally {
        this.checking = false;
        this.data.lastCheckedAt = this.now();
        this.save();
      }
      this.broadcast();
      return this.getState();
    })();
    this.inFlight = run;
    try {
      return await run;
    } finally {
      if (this.inFlight === run) this.inFlight = null;
    }
  }

  /** Opens the cached release page or starts the Setup exe download in the browser. */
  async openUpdate(kind: 'download' | 'page'): Promise<boolean> {
    const update = this.data.update;
    if (!update) return false;
    const download = update.downloadUrl && isTrustedReleaseUrl(update.downloadUrl) ? update.downloadUrl : null;
    const target = kind === 'download' && download ? download : update.releaseUrl;
    if (!isTrustedReleaseUrl(target)) return false;
    try {
      await shell.openExternal(target);
      return true;
    } catch {
      return false;
    }
  }
}
