import type {
  AppDataDeletePlan,
  AppDataDeleteResult,
  AppDataDeleteScope,
  LegalGateState,
  AppRepairState,
  AppUpdateInterval,
  AppUpdateState,
  NomaEvent,
} from '@noma/shared';

export interface NomaBridge {
  request(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<{ ok: true; data: unknown } | { ok: false; error: { code: string; message: string; hint: string | null } }>;
  info(): Promise<{ version: string; platform: string; arch: string; dataDir: string; daemonUrl: string | null; electron: string }>;
  reloadApp(): Promise<boolean>;
  openLogs(): Promise<string>;
  chooseFolder(title?: string): Promise<string | null>;
  chooseFile(title?: string, filters?: Array<{ name: string; extensions: string[] }>): Promise<string | null>;
  openPath(target: string): Promise<string>;
  showInFolder(target: string): Promise<void>;
  openExternal(url: string): Promise<boolean>;
  copy(text: string): Promise<boolean>;
  notify(title: string, body?: string): Promise<boolean>;
  uploadFile(serverId: string, dirPath: string, fileName: string, filePath: string): Promise<{ ok: true; data: unknown } | { ok: false; error: { code: string; message: string; hint: string | null } }>;
  uploadWorldArchive(serverId: string, folder: string, archiveFile: string): Promise<{ ok: true; data: unknown } | { ok: false; error: { code: string; message: string; hint: string | null } }>;
  downloadToFile(apiPath: string, defaultName: string): Promise<{ ok: boolean; path?: string; message?: string; hint?: string | null; canceled?: boolean }>;
  getUpdateState(): Promise<AppUpdateState>;
  setUpdateInterval(interval: AppUpdateInterval): Promise<AppUpdateState>;
  checkForUpdatesNow(): Promise<AppUpdateState>;
  openUpdate(kind: 'download' | 'page'): Promise<boolean>;
  onUpdateState(callback: (state: AppUpdateState) => void): () => void;
  getLegalState(): Promise<LegalGateState>;
  acceptLegal(): Promise<LegalGateState>;
  getDataDeletePlan(scope: AppDataDeleteScope): Promise<AppDataDeletePlan>;
  deleteAppData(scope: AppDataDeleteScope, confirm: string, relaunch?: boolean): Promise<AppDataDeleteResult>;
  getRepairState(): Promise<AppRepairState | null>;
  startRepair(): Promise<AppRepairState | null>;
  onRepairState(callback: (state: AppRepairState) => void): () => void;
  onEvent(callback: (event: NomaEvent | { type: 'hello'; data: unknown }) => void): () => void;
}

declare global {
  interface Window {
    noma: NomaBridge;
    __nomaShowFatal?: (error: unknown) => void;
    __nomaReady?: () => void;
  }
}
