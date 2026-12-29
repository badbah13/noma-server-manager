/**
 * Noma app data reset and delete helpers. These are pure so the desktop app, the Windows
 * uninstaller and the tests agree on exactly which folders Noma may delete.
 *
 * Rules:
 * - Only Noma's own folders are deleted. Server folders the user chose outside the data folder,
 *   custom backup folders, the Minecraft launcher and its instances are never touched.
 * - The uninstaller default is KEEP. Data is deleted only when the user picks Delete.
 * - The local backup folder inside Noma's data folder, downloaded runtimes, update downloads and
 *   Fix app helper tools are included when data is deleted for good.
 */
import os from 'node:os';
import path from 'node:path';
import { isPathInside } from './paths';

export const NOMA_APP_DATA_FOLDER = 'NomaServerManager';
export const NOMA_RUNTIME_TOOLS_FOLDER = 'NomaServerManagerRuntime';
export const NOMA_UPDATE_DOWNLOAD_FOLDERS = ['noma-updater', '@nomadesktop-updater'] as const;

export type AppDataDeleteScope = 'reset' | 'delete-all';
export type UninstallDataChoice = 'keep' | 'delete';

export const DATA_DELETE_SERVER_WARNING = 'Stop any running Minecraft server before deleting data. World files that are in use cannot be removed.';
export const DATA_DELETE_KEEP_NOTE =
  "Noma never deletes server folders you chose outside its data folder, custom backup folders, or your Minecraft launcher and its instances.";
export const DATA_DELETE_PROTECTED_MESSAGE = 'Noma refused to delete a folder outside its own folders. Nothing was deleted.';

export interface AppDataDeleteTarget {
  id: string;
  title: string;
  description: string;
  path: string;
}

export interface AppDataDeletePlan {
  scope: AppDataDeleteScope;
  dataDir: string;
  runtimeDir: string | null;
  targets: AppDataDeleteTarget[];
  warning: string;
  keepNote: string;
}

export interface AppDataDeleteFailure {
  path: string;
  reason: string;
}

export interface AppDataDeleteResult {
  ok: boolean;
  scope: AppDataDeleteScope;
  message: string;
  failed: AppDataDeleteFailure[];
  restarting: boolean;
}

/**
 * The only value that deletes data is the explicit choice "delete".
 * Missing, empty, unknown and "keep" choices all keep the data.
 */
export function normalizeUninstallDataChoice(value: unknown): UninstallDataChoice {
  return typeof value === 'string' && value.trim().toLowerCase() === 'delete' ? 'delete' : 'keep';
}

/** Text the user must type in the in-app confirmation dialog for the chosen action. */
export function expectedDataDeleteConfirmation(scope: AppDataDeleteScope): string {
  return scope === 'reset' ? 'RESET' : 'DELETE';
}

function isUnsafeBasePath(folder: string): boolean {
  const resolved = path.resolve(folder);
  if (resolved === path.parse(resolved).root) return true;
  const home = path.resolve(os.homedir());
  return resolved === home;
}

export interface BuildDataDeletePlanInput {
  scope: AppDataDeleteScope;
  dataDir: string;
  /** Required for "delete-all": the Local AppData folder that holds Noma tools and update downloads. */
  localAppData?: string | null;
}

/**
 * Builds the exact list of folders Noma will delete.
 * Every target is one of Noma's own folders. Any target outside those folders is refused.
 */
export function buildDataDeletePlan(input: BuildDataDeletePlanInput): AppDataDeletePlan {
  if (input.scope !== 'reset' && input.scope !== 'delete-all') {
    throw new Error('The data delete choice is not valid.');
  }
  if (typeof input.dataDir !== 'string' || !path.isAbsolute(input.dataDir)) {
    throw new Error('The Noma data folder must be an absolute path.');
  }
  const dataDir = path.resolve(input.dataDir);
  if (isUnsafeBasePath(dataDir)) {
    throw new Error(DATA_DELETE_PROTECTED_MESSAGE);
  }

  const targets: AppDataDeleteTarget[] = [
    {
      id: 'data',
      title: 'Noma data folder',
      path: dataDir,
      description: 'The Noma database, settings, themes, passwords, secrets, server records, profiles, schedules and any other files Noma made in this folder.',
    },
    {
      id: 'backups',
      title: 'Local backup folder',
      path: path.join(dataDir, 'backups'),
      description: "Noma's default local backups saved inside its data folder.",
    },
    {
      id: 'servers',
      title: 'Servers Noma made or imported into its data folder',
      path: path.join(dataDir, 'servers'),
      description: 'Server folders, worlds, configurations, mods and plugins that Noma created or imported inside its data folder.',
    },
    {
      id: 'runtimes',
      title: 'Downloaded Java runtimes',
      path: path.join(dataDir, 'runtimes'),
      description: 'Java runtimes that Noma downloaded into its data folder.',
    },
    {
      id: 'logs',
      title: 'Logs',
      path: path.join(dataDir, 'logs'),
      description: 'Noma application logs, server logs and crash reports.',
    },
    {
      id: 'cache',
      title: 'Cache and temporary files',
      path: path.join(dataDir, 'cache'),
      description: 'Noma cache and temporary files inside its data folder.',
    },
  ];

  let runtimeDir: string | null = null;
  let localAppData = '';
  if (input.scope === 'delete-all') {
    if (typeof input.localAppData !== 'string' || !path.isAbsolute(input.localAppData)) {
      throw new Error('The Local AppData folder must be an absolute path.');
    }
    localAppData = path.resolve(input.localAppData);
    if (isUnsafeBasePath(localAppData)) {
      throw new Error(DATA_DELETE_PROTECTED_MESSAGE);
    }
    if (isPathInside(dataDir, localAppData) || isPathInside(localAppData, dataDir)) {
      throw new Error(DATA_DELETE_PROTECTED_MESSAGE);
    }
    runtimeDir = path.join(localAppData, NOMA_RUNTIME_TOOLS_FOLDER);
    targets.push(
      {
        id: 'runtime-tools',
        title: 'Fix app downloads and helper tools',
        path: runtimeDir,
        description: 'Downloaded repair Setup files, the repair helper script, repair status files and copies of the app and service used by Fix app.',
      },
      {
        id: 'update-download',
        title: 'Update download folder',
        path: path.join(localAppData, NOMA_UPDATE_DOWNLOAD_FOLDERS[0]),
        description: 'Downloaded Noma update installer.',
      },
      {
        id: 'updater-cache',
        title: 'Updater download cache',
        path: path.join(localAppData, NOMA_UPDATE_DOWNLOAD_FOLDERS[1]),
        description: 'Cached downloaded Noma update installer.',
      },
    );
  }

  for (const target of targets) {
    const resolved = path.resolve(target.path);
    if (!path.isAbsolute(target.path) || isUnsafeBasePath(resolved)) {
      throw new Error(DATA_DELETE_PROTECTED_MESSAGE);
    }
    const insideData = isPathInside(dataDir, resolved);
    const insideLocal = Boolean(localAppData) && isPathInside(localAppData, resolved) && path.dirname(resolved) === localAppData;
    if (!insideData && !insideLocal) {
      throw new Error(DATA_DELETE_PROTECTED_MESSAGE);
    }
  }

  return {
    scope: input.scope,
    dataDir,
    runtimeDir,
    targets,
    warning: DATA_DELETE_SERVER_WARNING,
    keepNote: DATA_DELETE_KEEP_NOTE,
  };
}

/** True only when candidate is in the plan and is also one of Noma's allowed folders. */
export function isSafeDataDeleteTarget(plan: AppDataDeletePlan, candidate: string): boolean {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) return false;
  const resolved = path.resolve(candidate);
  if (isUnsafeBasePath(resolved)) return false;
  const norm = (p: string) => {
    const value = path.resolve(p);
    return process.platform === 'win32' ? value.toLowerCase() : value;
  };
  if (!plan.targets.some((target) => norm(target.path) === norm(resolved))) return false;
  if (isPathInside(plan.dataDir, resolved)) return true;
  if (plan.scope === 'delete-all' && plan.runtimeDir) {
    const localAppData = path.dirname(path.resolve(plan.runtimeDir));
    const allowed = [NOMA_RUNTIME_TOOLS_FOLDER, ...NOMA_UPDATE_DOWNLOAD_FOLDERS].map((name) => norm(path.join(localAppData, name)));
    return allowed.includes(norm(resolved));
  }
  return false;
}
