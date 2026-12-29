import { createContext, useContext } from 'react';
import type { AppRepairState, AppSettings, AppUpdateInterval, AppUpdateState, JavaRuntime, ServerSummary, SystemInfo } from '@noma/shared';

export type Page =
  | 'dashboard'
  | 'servers'
  | 'settings'
  | 'overview'
  | 'console'
  | 'players'
  | 'config'
  | 'mods'
  | 'plugins'
  | 'backups'
  | 'schedules'
  | 'monitoring'
  | 'health'
  | 'files'
  | 'worlds'
  | 'network'
  | 'external';

export const SERVER_PAGES: Array<{ id: Page; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'console', label: 'Console' },
  { id: 'players', label: 'Players' },
  { id: 'config', label: 'Configuration' },
  { id: 'mods', label: 'Mods' },
  { id: 'plugins', label: 'Plugins' },
  { id: 'backups', label: 'Backups' },
  { id: 'schedules', label: 'Schedules' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'health', label: 'Health & diagnostics' },
  { id: 'files', label: 'Files' },
  { id: 'worlds', label: 'Worlds' },
  { id: 'network', label: 'Network & sharing' },
  { id: 'external', label: 'External access' },
];

export const SERVER_PAGE_IDS = new Set<Page>(SERVER_PAGES.map((p) => p.id));

export interface AppContextValue {
  servers: ServerSummary[];
  selectedId: string | null;
  selected: ServerSummary | null;
  selectServer: (id: string | null, targetPage?: Page) => void;
  reloadServers: () => Promise<void>;
  page: Page;
  navigate: (page: Page) => void;
  settings: AppSettings | null;
  system: SystemInfo | null;
  java: JavaRuntime[];
  reloadJava: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  openWizard: (mode: 'create' | 'import') => void;
  /** Incremented when backups, mods, plugins or schedules change. */
  tick: number;
  updateState: AppUpdateState | null;
  setUpdateInterval: (interval: AppUpdateInterval) => Promise<void>;
  checkForUpdatesNow: () => Promise<AppUpdateState | null>;
  repairState: AppRepairState | null;
  startRepair: () => Promise<AppRepairState | null>;
}

export const AppCtx = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppCtx);
  if (!value) throw new Error('AppCtx is missing');
  return value;
}
