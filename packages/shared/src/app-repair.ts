/**
 * Noma "Fix app" (repair) helpers. They are pure so they can be tested and reused by the desktop
 * main process. The repair only replaces program files from the matching GitHub release. All
 * user data stays in the data folder and must never be touched by repair staging or install.
 */
import path from 'node:path';
import { GITHUB_UPDATE_REPO, compareAppVersions, parseReleaseInfo, type AppUpdateInfo } from './app-update';
import { isPathInside } from './paths';

export const REPAIR_RELEASES_PAGE_URL = `https://github.com/${GITHUB_UPDATE_REPO}/releases`;
export const REPAIR_WORK_ROOT_NAME = 'NomaServerManagerRuntime';
export const REPAIR_APP_EXE_NAME = 'Noma Server Manager.exe';

export const REPAIR_UNSUPPORTED_MESSAGE = 'Fix app works only in the installed Windows version of Noma Server Manager.';
export const REPAIR_REFUSED_DATA_MESSAGE = 'Noma refused the repair because a repair file would overlap your user data folder. Your data is safe.';
export const REPAIR_FINDING_MESSAGE = 'Looking for the matching GitHub release...';
export const REPAIR_DOWNLOAD_FAILED_MESSAGE = 'The installer download failed. Check your internet connection and try again.';
export const REPAIR_NO_RELEASE_MESSAGE = (version: string): string => `No GitHub release was found for version ${version}.`;
export const REPAIR_NO_INSTALLER_MESSAGE = (version: string): string => `The GitHub release for version ${version} has no Windows Setup installer.`;
export const REPAIR_LOOKUP_FAILED_MESSAGE = 'Could not reach GitHub to find the matching release. Check your internet connection and try again.';
export const REPAIR_HELPER_FAILED_MESSAGE = 'Noma could not start the repair helper. Try again.';
export const REPAIR_STALE_MESSAGE = 'The last repair did not finish. Try again.';
export const REPAIR_DONE_MESSAGE = 'Fix app finished. Noma was repaired and your servers and settings are still here.';

export type RepairPhase = 'idle' | 'finding' | 'downloading' | 'installing' | 'restarting' | 'done' | 'error';

export interface AppRepairState {
  phase: RepairPhase;
  currentVersion: string;
  /** Download progress 0..100 when available. */
  percent: number | null;
  message: string;
  /** Reason shown in the clear failed state. */
  error: string | null;
  /** True when the exact GitHub release (or its Setup exe) could not be found. */
  notFound: boolean;
  /** GitHub releases page offered when the matching release cannot be found. */
  releasesUrl: string;
  canRetry: boolean;
  updatedAt: number;
}

export interface RepairStoredStatus {
  phase: 'installing' | 'restarting' | 'done' | 'error';
  message: string;
  error: string | null;
  updatedAt: number;
}

/**
 * Finds the GitHub release whose tag is exactly the installed version.
 * Drafts are ignored. Newer or older releases never match a repair.
 */
export function selectReleaseForVersion(releases: unknown, installedVersion: string): AppUpdateInfo | null {
  if (!Array.isArray(releases)) return null;
  for (const raw of releases) {
    const info = parseReleaseInfo(raw);
    if (!info) continue;
    try {
      if (compareAppVersions(info.version, installedVersion) === 0) return info;
    } catch {
      // Ignore releases whose tag is not a valid version.
    }
  }
  return null;
}

/** True when candidate is the data folder or inside it. */
export function isInsideUserData(dataDir: string, candidate: string): boolean {
  return isPathInside(dataDir, candidate);
}

function safeVersionSegment(version: string): string {
  if (typeof version !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(version)) {
    throw new Error('The installed version is not valid.');
  }
  return version;
}

export function daemonRuntimeRoot(localAppData: string): string {
  return path.join(localAppData, REPAIR_WORK_ROOT_NAME, 'runtime');
}

/** Separate folder for the background service runtime, outside the program and data folders. */
export function daemonRuntimeDir(localAppData: string, version: string): string {
  return path.join(daemonRuntimeRoot(localAppData), safeVersionSegment(version));
}

export interface RepairPlanInput {
  localAppData: string;
  dataDir: string;
  installDir: string;
  version: string;
}

export interface RepairPlan {
  version: string;
  dataDir: string;
  localAppData: string;
  workDir: string;
  repairDir: string;
  installerPath: string;
  helperPath: string;
  statusPath: string;
  installDir: string;
  appExe: string;
}

/**
 * Builds the repair staging paths and enforces the safe-data rules:
 * every file the repair writes is outside the user data folder, and the repair files are
 * outside the program folder that the installer replaces.
 */
export function buildRepairPlan(input: RepairPlanInput): RepairPlan {
  const { localAppData, dataDir, installDir } = input;
  if (!path.isAbsolute(localAppData) || !path.isAbsolute(dataDir) || !path.isAbsolute(installDir)) {
    throw new Error('Repair paths must be absolute.');
  }
  const version = safeVersionSegment(input.version);
  const workDir = path.join(localAppData, REPAIR_WORK_ROOT_NAME);
  const repairDir = path.join(workDir, 'repair');
  const installerPath = path.join(repairDir, `Noma-Server-Manager-Setup-${version}.exe`);
  const helperPath = path.join(repairDir, 'noma-repair.ps1');
  const statusPath = path.join(repairDir, 'repair-status.json');
  const appExe = path.join(installDir, REPAIR_APP_EXE_NAME);

  if (path.resolve(dataDir) === path.resolve(installDir) || isPathInside(dataDir, installDir)) {
    throw new Error('The program folder cannot be inside the user data folder.');
  }
  for (const target of [workDir, repairDir, installerPath, helperPath, statusPath, appExe]) {
    if (isPathInside(dataDir, target)) {
      throw new Error('A repair file cannot be inside the user data folder.');
    }
  }
  for (const target of [repairDir, installerPath, helperPath, statusPath]) {
    if (isPathInside(installDir, target)) {
      throw new Error('Repair staging files cannot be inside the program folder.');
    }
  }
  return { version, dataDir, localAppData, workDir, repairDir, installerPath, helperPath, statusPath, installDir, appExe };
}

/**
 * Silent NSIS installer arguments for an in-place reinstall. `/D=` must stay last and is not
 * quoted, per NSIS rules. The user data folder is never passed to the installer.
 */
export function buildRepairInstallerArgs(installDir: string): string[] {
  if (!path.isAbsolute(installDir)) throw new Error('The program folder must be an absolute path.');
  return ['/S', '--updated', '/currentuser', `/D=${installDir}`];
}

export function normalizeRepairStatus(value: unknown): RepairStoredStatus | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const phase = v.phase;
  if (phase !== 'installing' && phase !== 'restarting' && phase !== 'done' && phase !== 'error') return null;
  if (typeof v.message !== 'string' || !v.message.trim()) return null;
  const updatedAt = typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) ? v.updatedAt : 0;
  return {
    phase,
    message: v.message.trim().slice(0, 2000),
    error: typeof v.error === 'string' && v.error.trim() ? v.error.trim().slice(0, 2000) : null,
    updatedAt,
  };
}
