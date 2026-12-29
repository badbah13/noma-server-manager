import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppDataDeletePlan,
  AppDataDeleteResult,
  AppDataDeleteScope,
  LegalGateState,
  AppRepairState,
  AppUpdateInterval,
  AppUpdateState,
} from '@noma/shared';

const nomaApi = {
  request: (method: string, path: string, body?: unknown, timeoutMs?: number): Promise<{ ok: true; data: unknown } | { ok: false; error: { code: string; message: string; hint: string | null } }> =>
    ipcRenderer.invoke('noma:request', { method, path, body, timeoutMs }),

  info: (): Promise<{ version: string; platform: string; arch: string; dataDir: string; daemonUrl: string | null; electron: string }> => ipcRenderer.invoke('noma:info'),

  reloadApp: (): Promise<boolean> => ipcRenderer.invoke('noma:reload-app'),
  openLogs: (): Promise<string> => ipcRenderer.invoke('noma:open-logs'),

  chooseFolder: (title?: string): Promise<string | null> => ipcRenderer.invoke('noma:dialog', { type: 'folder', title }),
  chooseFile: (title?: string, filters?: Array<{ name: string; extensions: string[] }>): Promise<string | null> => ipcRenderer.invoke('noma:dialog', { type: 'file', title, filters }),

  openPath: (target: string): Promise<string> => ipcRenderer.invoke('noma:open-path', target),
  showInFolder: (target: string): Promise<void> => ipcRenderer.invoke('noma:show-in-folder', target),
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('noma:open-external', url),
  copy: (text: string): Promise<boolean> => ipcRenderer.invoke('noma:copy', text),
  notify: (title: string, body?: string): Promise<boolean> => ipcRenderer.invoke('noma:notify', { title, body }),

  uploadFile: (serverId: string, dirPath: string, fileName: string, filePath: string) => ipcRenderer.invoke('noma:upload', { serverId, dirPath, fileName, filePath }),
  uploadWorldArchive: (serverId: string, folder: string, archiveFile: string) => ipcRenderer.invoke('noma:upload-world', { serverId, folder, archiveFile }),
  downloadToFile: (apiPath: string, defaultName: string): Promise<{ ok: boolean; path?: string; message?: string; hint?: string | null; canceled?: boolean }> =>
    ipcRenderer.invoke('noma:download', { apiPath, defaultName }),

  getUpdateState: (): Promise<AppUpdateState> => ipcRenderer.invoke('noma:update-state'),
  setUpdateInterval: (interval: AppUpdateInterval): Promise<AppUpdateState> => ipcRenderer.invoke('noma:update-interval', interval),
  checkForUpdatesNow: (): Promise<AppUpdateState> => ipcRenderer.invoke('noma:update-check'),
  openUpdate: (kind: 'download' | 'page'): Promise<boolean> => ipcRenderer.invoke('noma:update-open', kind),
  onUpdateState: (callback: (state: AppUpdateState) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: AppUpdateState) => callback(state);
    ipcRenderer.on('noma:update-state', listener);
    return () => ipcRenderer.removeListener('noma:update-state', listener);
  },

  getLegalState: (): Promise<LegalGateState> => ipcRenderer.invoke('noma:legal-state'),
  acceptLegal: (): Promise<LegalGateState> => ipcRenderer.invoke('noma:legal-accept'),

  getDataDeletePlan: (scope: AppDataDeleteScope): Promise<AppDataDeletePlan> => ipcRenderer.invoke('noma:data-plan', scope),
  deleteAppData: (scope: AppDataDeleteScope, confirm: string, relaunch = true): Promise<AppDataDeleteResult> =>
    ipcRenderer.invoke('noma:data-delete', { scope, confirm, relaunch }),

  getRepairState: (): Promise<AppRepairState | null> => ipcRenderer.invoke('noma:repair-state'),
  startRepair: (): Promise<AppRepairState | null> => ipcRenderer.invoke('noma:repair-start'),
  onRepairState: (callback: (state: AppRepairState) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: AppRepairState) => callback(state);
    ipcRenderer.on('noma:repair-state', listener);
    return () => ipcRenderer.removeListener('noma:repair-state', listener);
  },

  onEvent: (callback: (event: unknown) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, event: unknown) => callback(event);
    ipcRenderer.on('noma:event', listener);
    return () => ipcRenderer.removeListener('noma:event', listener);
  },
};

contextBridge.exposeInMainWorld('noma', nomaApi);

export type NomaBridge = typeof nomaApi;
