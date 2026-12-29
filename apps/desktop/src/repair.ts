import { app } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  REPAIR_DONE_MESSAGE,
  REPAIR_DOWNLOAD_FAILED_MESSAGE,
  REPAIR_HELPER_FAILED_MESSAGE,
  REPAIR_REFUSED_DATA_MESSAGE,
  REPAIR_RELEASES_PAGE_URL,
  REPAIR_STALE_MESSAGE,
  REPAIR_UNSUPPORTED_MESSAGE,
  buildRepairPlan,
  normalizeRepairStatus,
  type AppRepairState,
  type RepairPlan,
  type RepairStoredStatus,
} from '@noma/shared';
import { RepairError, downloadInstaller, findRepairRelease } from './repair-core';
import { REPAIR_HELPER_SCRIPT } from './repair-helper-script';

interface RepairWindow {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

interface AppRepairOptions {
  dataDir: string;
  currentVersion: string;
  getWindow: () => RepairWindow | null;
  localAppData?: string;
  installDir?: string;
  appExe?: string;
  isPackaged?: boolean;
  isPortable?: boolean;
  platform?: NodeJS.Platform;
  appPid?: number;
  fetchImpl?: typeof fetch;
  quitApp?: () => void;
  now?: () => number;
}

const STALE_WAIT_MS = 10 * 60_000;
const QUIT_DELAY_MS = 1500;

/**
 * "Fix app" (repair): downloads the Setup exe for the installed version from GitHub and runs a
 * small detached helper that reinstalls program files after the window closes and reopens Noma.
 * Repair staging lives in %LOCALAPPDATA%\NomaServerManagerRuntime, never in the user data folder.
 * The running daemon and Minecraft servers use a separate runtime folder and keep running.
 */
export class AppRepair {
  private readonly opts: AppRepairOptions;
  private readonly plan: RepairPlan | null;
  private state: AppRepairState;
  private busy = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private waitingSince = 0;

  constructor(opts: AppRepairOptions) {
    this.opts = opts;
    let plan: RepairPlan | null = null;
    try {
      plan = buildRepairPlan({
        localAppData: opts.localAppData ?? defaultLocalAppData(),
        dataDir: opts.dataDir,
        installDir: opts.installDir ?? path.dirname(opts.appExe ?? app.getPath('exe')),
        version: opts.currentVersion,
      });
    } catch {
      plan = null;
    }
    this.plan = plan;
    this.state = {
      phase: 'idle',
      currentVersion: opts.currentVersion,
      percent: null,
      message: 'Fix app reinstalls the same version from GitHub. Your servers, worlds and settings are not touched.',
      error: null,
      notFound: false,
      releasesUrl: REPAIR_RELEASES_PAGE_URL,
      canRetry: false,
      updatedAt: this.now(),
    };
    const stored = this.readStoredStatus();
    if (stored) this.applyStoredStatus(stored);
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private readStoredStatus(): RepairStoredStatus | null {
    if (!this.plan) return null;
    try {
      return normalizeRepairStatus(JSON.parse(fs.readFileSync(this.plan.statusPath, 'utf8')));
    } catch {
      return null;
    }
  }

  private writeStoredStatus(status: RepairStoredStatus): void {
    if (!this.plan) return;
    try {
      fs.mkdirSync(this.plan.repairDir, { recursive: true });
      const tmp = `${this.plan.statusPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(status), 'utf8');
      fs.renameSync(tmp, this.plan.statusPath);
    } catch {
      // Repair status is best effort; the helper writes its own final status.
    }
  }

  private applyStoredStatus(stored: RepairStoredStatus): void {
    const now = this.now();
    const done = stored.phase === 'done';
    const failed = stored.phase === 'error';
    this.state = {
      ...this.state,
      phase: stored.phase,
      percent: null,
      message: stored.message,
      error: failed ? (stored.error ?? stored.message) : null,
      notFound: false,
      canRetry: failed,
      updatedAt: stored.updatedAt || now,
    };
    if (stored.phase === 'installing' || stored.phase === 'restarting') {
      this.waitingSince = now;
    } else if (done) {
      this.state.message = stored.message || REPAIR_DONE_MESSAGE;
    }
  }

  getState(): AppRepairState {
    return this.state;
  }

  private broadcast(): void {
    try {
      const win = this.opts.getWindow();
      if (!win || win.isDestroyed()) return;
      win.webContents.send('noma:repair-state', this.getState());
    } catch {
      // Renderer may be closing.
    }
  }

  private update(patch: Partial<AppRepairState>): AppRepairState {
    this.state = { ...this.state, ...patch, updatedAt: this.now() };
    this.broadcast();
    return this.state;
  }

  /** Checks for a final status written by the helper while the window was closed. */
  start(): void {
    if (this.state.phase === 'installing' || this.state.phase === 'restarting') this.beginPolling();
  }

  stop(): void {
    this.stopPolling();
  }

  private beginPolling(): void {
    if (this.pollTimer) return;
    if (!this.waitingSince) this.waitingSince = this.now();
    this.pollTimer = setInterval(() => this.checkStoredStatus(), 1000);
    this.pollTimer.unref?.();
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private checkStoredStatus(): void {
    if (this.busy) return;
    const stored = this.readStoredStatus();
    const now = this.now();
    if (stored && stored.phase !== this.state.phase) {
      this.waitingSince = now;
      this.applyStoredStatus(stored);
      this.broadcast();
      if (stored.phase === 'done' || stored.phase === 'error') {
        this.stopPolling();
        return;
      }
    }
    if (this.state.phase === 'installing' || this.state.phase === 'restarting') {
      if (now - this.waitingSince > STALE_WAIT_MS) {
        this.stopPolling();
        this.update({ phase: 'error', percent: null, message: REPAIR_STALE_MESSAGE, error: REPAIR_STALE_MESSAGE, canRetry: true, notFound: false });
      }
    } else {
      this.stopPolling();
    }
  }

  private fail(message: string, notFound: boolean, persist: boolean): AppRepairState {
    const now = this.now();
    if (persist) this.writeStoredStatus({ phase: 'error', message, error: message, updatedAt: now });
    return this.update({ phase: 'error', percent: null, message, error: message, notFound, canRetry: true, updatedAt: now });
  }

  async startRepair(): Promise<AppRepairState> {
    if (this.busy) return this.getState();
    this.busy = true;
    this.stopPolling();
    this.waitingSince = 0;
    try {
      return await this.runRepair();
    } finally {
      this.busy = false;
    }
  }

  private async runRepair(): Promise<AppRepairState> {
    const version = this.opts.currentVersion;
    const platform = this.opts.platform ?? process.platform;
    const packaged = this.opts.isPackaged ?? app.isPackaged;
    const portable = this.opts.isPortable ?? Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
    if (platform !== 'win32' || !packaged || portable) {
      return this.fail(REPAIR_UNSUPPORTED_MESSAGE, false, false);
    }
    if (!this.plan) {
      return this.fail(REPAIR_REFUSED_DATA_MESSAGE, false, false);
    }
    const plan = this.plan;
    this.update({
      phase: 'finding',
      percent: null,
      message: `Looking for Noma Server Manager ${version} on GitHub...`,
      error: null,
      notFound: false,
      canRetry: false,
    });

    let release;
    try {
      release = await findRepairRelease(version, this.opts.fetchImpl);
    } catch (e) {
      const notFound = e instanceof RepairError && e.notFound;
      const message = e instanceof Error ? e.message : 'Could not find the matching GitHub release.';
      return this.fail(message, notFound, Boolean(plan));
    }
    if (!release.downloadUrl) {
      return this.fail(`The GitHub release for version ${version} has no Windows Setup installer.`, true, Boolean(plan));
    }

    const assetName = release.assetName ?? `Noma Server Manager Setup ${version}.exe`;
    this.update({
      phase: 'downloading',
      percent: 0,
      message: `Downloading ${assetName}...`,
      error: null,
      notFound: false,
      canRetry: false,
    });
    try {
      await fsp.rm(plan.installerPath, { force: true }).catch(() => undefined);
      await downloadInstaller({
        url: release.downloadUrl,
        destPath: plan.installerPath,
        dataDir: plan.dataDir,
        expectedBytes: release.downloadBytes ?? null,
        fetchImpl: this.opts.fetchImpl,
        onProgress: (percent) => {
          this.update({
            phase: 'downloading',
            percent,
            message: percent !== null ? `Downloading ${assetName}... ${percent}%` : `Downloading ${assetName}...`,
          });
        },
      });
    } catch (e) {
      await fsp.rm(plan.installerPath, { force: true }).catch(() => undefined);
      const message = e instanceof Error ? e.message : REPAIR_DOWNLOAD_FAILED_MESSAGE;
      return this.fail(message, false, Boolean(plan));
    }

    try {
      fs.mkdirSync(plan.repairDir, { recursive: true });
      fs.writeFileSync(plan.helperPath, REPAIR_HELPER_SCRIPT, 'utf8');
      const now = this.now();
      this.writeStoredStatus({ phase: 'installing', message: 'Installing Noma Server Manager...', error: null, updatedAt: now });
      this.update({
        phase: 'installing',
        percent: 100,
        message: 'Installing now. Noma will close and reopen by itself. Running Minecraft servers stay online.',
        error: null,
        notFound: false,
        canRetry: false,
      });
      const helperArgs = [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        plan.helperPath,
        '-AppPid',
        String(this.opts.appPid ?? process.pid),
        '-InstallerPath',
        plan.installerPath,
        '-InstallDir',
        plan.installDir,
        '-AppExe',
        plan.appExe,
        '-StatusFile',
        plan.statusPath,
      ];
      await this.launchHelper('powershell.exe', helperArgs, plan.repairDir);
    } catch {
      await fsp.rm(plan.statusPath, { force: true }).catch(() => undefined);
      await fsp.rm(plan.installerPath, { force: true }).catch(() => undefined);
      return this.fail(REPAIR_HELPER_FAILED_MESSAGE, false, false);
    }

    const quit = this.opts.quitApp ?? (() => app.quit());
    const timer = setTimeout(quit, QUIT_DELAY_MS);
    timer.unref?.();
    return this.getState();
  }

  private launchHelper(command: string, args: string[], cwd: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const child = spawn(command, args, { cwd, detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve();
      });
    });
  }
}

function defaultLocalAppData(): string {
  return process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
}
