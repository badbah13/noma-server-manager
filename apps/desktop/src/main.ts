import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, shell } from 'electron';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  NomaClient,
  daemonChanged,
  ensureDaemon,
  readDaemonInfo,
  resolveDataDir,
  type DaemonInfo,
} from '@noma/server-manager';
import {
  NomaError,
  buildDataDeletePlan,
  expectedDataDeleteConfirmation,
  toNomaError,
  type AppDataDeletePlan,
  type AppDataDeleteResult,
  type AppDataDeleteScope,
  type NomaEvent,
} from '@noma/shared';
import { AppUpdater } from './updater';
import { AppRepair } from './repair';
import { prepareDaemonRuntime } from './runtime';
import { deleteNomaDataFolders } from './app-data';
import { acceptLegalDocuments, getLegalGateState } from './legal';

const APP_VERSION = '1.0.5';
const dataDir = resolveDataDir();

let mainWindow: BrowserWindow | null = null;
const updater = new AppUpdater({ dataDir, currentVersion: APP_VERSION, getWindow: () => mainWindow });
let repair: AppRepair | null = null;

function localAppDataDir(): string {
  if (process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
  return path.join(os.homedir(), 'AppData', 'Local');
}
// Kept in one object so TypeScript does not narrow the values to null across async calls.
const svc: { client: NomaClient | null; info: DaemonInfo | null } = { client: null, info: null };

function currentClient(): NomaClient | null {
  return svc.client as NomaClient | null;
}
let eventsController: AbortController | null = null;
let daemonStartPromise: Promise<void> | null = null;

/** Writes a startup or renderer problem to the application log. Never throws. */
function currentDataDeletePlan(scope: AppDataDeleteScope): AppDataDeletePlan {
  return buildDataDeletePlan({ scope, dataDir, localAppData: localAppDataDir() });
}

/** Stops the local Noma service cleanly before its data folder is removed. */
async function stopDaemonForDataDelete(): Promise<void> {
  dataDeleteInProgress = true;
  eventsController?.abort();
  eventsController = null;
  const info = svc.info ?? readDaemonInfo(dataDir);
  svc.client = null;
  svc.info = null;
  if (!info) return;
  try {
    const client = new NomaClient({ baseUrl: info.url, token: info.token });
    await client.request('POST', '/api/daemon/shutdown', {}, { timeoutMs: 5000 });
  } catch {
    // The service may already be stopped.
  }
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    let alive = true;
    try {
      process.kill(info.pid, 0);
    } catch {
      alive = false;
    }
    if (!alive) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  try {
    process.kill(info.pid);
  } catch {
    // ignore
  }
}

function logDesktopError(message: string): void {
  try {
    const dir = path.join(dataDir, 'logs', 'application');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'desktop-errors.log'), `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Logging must never break the app.
  }
}

function distPath(...parts: string[]): string {
  return path.join(__dirname, ...parts);
}

// Single instance: a second launch focuses the existing window instead of opening two managers.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function setupMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [{ role: 'quit' }],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Open data folder',
          click: () => {
            void shell.openPath(dataDir);
          },
        },
        {
          label: 'About Noma Server Manager',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: 'Noma Server Manager',
              message: `Noma Server Manager ${APP_VERSION}`,
              detail: `Local-first Minecraft server manager.\nData folder: ${dataDir}\nElectron ${process.versions.electron} · Node ${process.versions.node}`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const smokeErrors: string[] = [];
const smokeRequests: Array<{ t: number; m: string; p: string }> = [];
let smokeEventCount = 0;

/** Automated UI walkthrough for verification: set NOMA_SMOKE_DIR to a folder for screenshots and a report. */
async function runSmoke(outputDir: string): Promise<void> {
  const win = mainWindow;
  if (!win) return;
  const wc = win.webContents;
  await fsp.mkdir(outputDir, { recursive: true });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const report: Array<Record<string, unknown>> = [];
  const shot = async (name: string) => {
    const img = await wc.capturePage();
    await fsp.writeFile(path.join(outputDir, `${name}.png`), img.toPNG());
  };
  const clickText = (text: string) =>
    wc.executeJavaScript(
      `(() => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim(); const b = [...document.querySelectorAll('button')].find((x) => { const t = norm(x.textContent); return t === ${JSON.stringify(text)} || t.startsWith(${JSON.stringify(text)} + ' '); }); if (!b || b.disabled) return false; b.click(); return true; })()`,
    );
  const snapshot = () =>
    wc.executeJavaScript(
      `(() => ({ title: document.querySelector('.page-title')?.textContent ?? '', textLength: document.body.innerText.length, pageError: document.querySelector('.error-note')?.textContent?.slice(0, 300) ?? null, bodyStart: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 400) }))()`,
    );
  await wait(1500);
  await clickText('Skip tour');
  await wait(400);
  await shot('00-start');
  report.push({ step: 'start', ...(await snapshot()) });
  const steps = ['Dashboard', 'Servers', 'Overview', 'Console', 'Players', 'Configuration', 'Mods', 'Plugins', 'Backups', 'Schedules', 'Monitoring', 'Health & diagnostics', 'Files', 'Worlds', 'Network & sharing', 'External access', 'Settings', 'Dashboard'];
  for (let i = 0; i < steps.length; i++) {
    const clicked = await clickText(steps[i]);
    await wait(1400);
    const snap = await snapshot();
    report.push({ step: steps[i], clicked, ...snap });
    await shot(`${String(i + 1).padStart(2, '0')}-${steps[i].toLowerCase().replace(/[^a-z0-9]+/g, '-')}`);
  }
  // Theme, accent and motion verification through the real settings API and rendered CSS.
  await clickText('Settings');
  await wait(900);
  await wc.executeJavaScript(`(() => { window.__smokeEvt = null; window.__smokeEvtTypes = []; window.__smokeSettingEvt = null; window.noma.onEvent((e) => { window.__smokeEvt = e && e.type; window.__smokeEvtTypes.push(e && e.type); if (e && e.type === 'settings') window.__smokeSettingEvt = e.data; }); return true; })()`);
  const patchSetting = (body: Record<string, unknown>) =>
    wc.executeJavaScript(`window.noma.request('PATCH', '/api/settings', ${JSON.stringify(body)})`);
  const uiState = () =>
    wc.executeJavaScript(
      `(() => { const b = getComputedStyle(document.body); const t = document.querySelector('.page-title'); const c = document.querySelector('.card'); return { dataset: { ...document.documentElement.dataset }, bodyBg: b.backgroundColor, bodyColor: b.color, titleColor: t ? getComputedStyle(t).color : null, cardBg: c ? getComputedStyle(c).backgroundColor : null, cardColor: c ? getComputedStyle(c).color : null }; })()`,
    );
  for (const theme of ['dark', 'light', 'system', 'midnight', 'amoled', 'high-contrast']) {
    const pr = await patchSetting({ theme, followSystemTheme: false });
    await wait(900);
    const fetched = await wc.executeJavaScript(`window.noma.request('GET', '/api/settings')`);
    const evt = await wc.executeJavaScript(`window.__smokeEvt`);
    report.push({ step: `theme:${theme}`, patchOk: (pr as { ok?: boolean })?.ok, patchError: (pr as { error?: unknown })?.error ?? null, fetchedTheme: (fetched as { data?: { theme?: string } })?.data?.theme ?? null, evt, ...(await snapshot()), ui: await uiState() });
    await shot(`theme-${theme}`);
  }
  for (const accent of ['copper', 'blue', 'green', 'purple', 'red', 'teal']) {
    await patchSetting({ accentColor: accent });
    await wait(350);
    report.push({ step: `accent:${accent}`, ui: await uiState() });
  }
  await shot('accent-teal');
  for (const [label, body] of [
    ['motion-full', { theme: 'dark', animationIntensity: 'full', reduceMotion: false }],
    ['motion-reduced', { animationIntensity: 'reduced', reduceMotion: false }],
    ['motion-system-reduced', { animationIntensity: 'full', reduceMotion: true }],
    ['motion-off', { animationIntensity: 'off', reduceMotion: false }],
  ] as Array<[string, Record<string, unknown>]>) {
    await patchSetting(body);
    await wait(500);
    report.push({ step: label, ui: await uiState() });
    await shot(label);
  }
  const evtTypes = await wc.executeJavaScript(`window.__smokeEvtTypes`);
  const settingEvt = await wc.executeJavaScript(`window.__smokeSettingEvt`);
  report.push({ step: 'debug-events', evtTypes, settingEvtTheme: (settingEvt as { theme?: string } | null)?.theme ?? null });
  await patchSetting({ theme: 'dark', animationIntensity: 'full', reduceMotion: false, accentColor: 'copper' });
  await wait(300);
  // Setup wizard verification.
  await clickText('New server');
  await wait(900);
  await shot('wizard-edition');
  report.push({ step: 'wizard-edition', ...(await snapshot()) });
  await wc.executeJavaScript(
    `(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('Bedrock EditionOfficial')); if (!b) return false; b.click(); return true; })()`,
  );
  await wait(400);
  await shot('wizard-bedrock-selected');
  await clickText('Continue');
  await wait(2500);
  await shot('wizard-bedrock-version');
  report.push({ step: 'wizard-bedrock-version', ...(await snapshot()) });
  await clickText('Cancel');
  await wait(600);
  const requestCounts: Record<string, number> = {};
  for (const r of smokeRequests) {
    const key = `${r.m} ${r.p.split('?')[0].replace(/srv_[a-z0-9]+/g, ':id')}`;
    requestCounts[key] = (requestCounts[key] ?? 0) + 1;
  }
  await fsp.writeFile(path.join(outputDir, 'report.json'), JSON.stringify({ report, consoleErrors: smokeErrors, smokeEventCount, requestCounts, firstRequests: smokeRequests.slice(0, 40) }, null, 2));
  app.quit();
}

async function startDaemon(): Promise<void> {
  const sourceWasmPath = distPath('..', 'daemon', 'sql-wasm.wasm');
  const daemonEntry = distPath('..', 'daemon', 'daemon.cjs');
  if (!fs.existsSync(daemonEntry)) {
    throw new NomaError('DAEMON_FAILED', 'The Noma service files are missing from this installation.', {
      hint: 'Reinstall Noma Server Manager. If you run from source, run "npm run build" first.',
      details: daemonEntry,
    });
  }
  let spawnCommand = process.execPath;
  let spawnArgs = [daemonEntry];
  let wasmPath = sourceWasmPath;
  // Installed Windows app: run the service from a separate local runtime folder so the installer
  // can replace program files during "Fix app" without stopping the service or its servers.
  if (process.platform === 'win32' && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE) {
    try {
      const runtime = prepareDaemonRuntime({
        localAppData: localAppDataDir(),
        version: APP_VERSION,
        exePath: process.execPath,
        daemonEntry,
        wasmPath: sourceWasmPath,
      });
      spawnCommand = runtime.command;
      spawnArgs = runtime.args;
      wasmPath = runtime.wasmPath;
    } catch (e) {
      throw new NomaError('DAEMON_FAILED', 'The local Noma service runtime could not be prepared.', {
        hint: 'Check free disk space, then try again.',
        details: e instanceof Error ? e.message : String(e),
      });
    }
  }
  const existing = readDaemonInfo(dataDir);
  const result = await ensureDaemon({
    dataDir,
    wasmPath,
    spawn: {
      command: spawnCommand,
      args: spawnArgs,
      env: { ELECTRON_RUN_AS_NODE: '1', NOMA_SQL_WASM: wasmPath, NOMA_APP_VERSION: APP_VERSION },
    },
  });
  void existing;
  svc.info = result.info;
  svc.client = new NomaClient({ baseUrl: result.info.url, token: result.info.token });
  subscribeToEvents();
}

/** Subscribes to the current daemon's event stream. Called again whenever the daemon changes. */
function subscribeToEvents(): void {
  const client = currentClient();
  if (!client) return;
  eventsController?.abort();
  eventsController = new AbortController();
  const ctrl = eventsController;
  void client
    .subscribeEvents(
      {
        onEvent: (event) => {
          const real = event as NomaEvent;
          smokeEventCount++;
          mainWindow?.webContents.send('noma:event', real);
          if (real.type === 'notification') {
            const n = real.data;
            if (Notification.isSupported()) {
              const note = new Notification({ title: n.title, body: n.body || 'Noma Server Manager' });
              note.on('click', () => {
                mainWindow?.show();
                mainWindow?.focus();
              });
              note.show();
            }
          }
        },
        onClose: () => {
          // The stream dropped (for example the daemon restarted on a new port). Follow the daemon on disk.
          if (ctrl === eventsController) void followDaemonChange();
        },
      },
      ctrl.signal,
    )
    .catch(() => undefined);
}

/** Tells the window that the local service was replaced, so every page reloads real state. */
function notifyRendererDaemonReconnected(): void {
  mainWindow?.webContents.send('noma:event', { type: 'daemon:reconnected', data: { reason: 'The local Noma service restarted.' } } satisfies NomaEvent);
}

let followingDaemon = false;
let dataDeleteInProgress = false;

/** After the event stream drops, switches to the daemon written in daemon.json when it differs from the current one. */
async function followDaemonChange(): Promise<void> {
  if (followingDaemon || dataDeleteInProgress) return;
  const next = readDaemonInfo(dataDir);
  if (!daemonChanged(svc.info, next)) return;
  followingDaemon = true;
  try {
    const info = next as DaemonInfo;
    svc.info = info;
    svc.client = new NomaClient({ baseUrl: info.url, token: info.token });
    subscribeToEvents();
    notifyRendererDaemonReconnected();
  } finally {
    followingDaemon = false;
  }
}

function ensureDaemonStarted(): Promise<void> {
  if (dataDeleteInProgress) return Promise.resolve();
  if (svc.client && svc.info) return Promise.resolve();
  if (!daemonStartPromise) {
    daemonStartPromise = startDaemon().finally(() => {
      daemonStartPromise = null;
    });
  }
  return daemonStartPromise;
}

interface RequestPayload {
  method: string;
  path: string;
  body?: unknown;
  timeoutMs?: number;
}

async function handleRequest(payload: RequestPayload): Promise<{ ok: true; data: unknown } | { ok: false; error: { code: string; message: string; hint: string | null } }> {
  const allowedMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  const method = String(payload?.method ?? 'GET').toUpperCase();
  const apiPath = String(payload?.path ?? '');
  if (process.env.NOMA_SMOKE_DIR) smokeRequests.push({ t: Date.now(), m: method, p: apiPath });
  if (!allowedMethods.has(method) || !apiPath.startsWith('/api/') || apiPath.includes('..')) {
    return { ok: false, error: { code: 'INVALID_INPUT', message: 'The request is not valid.', hint: null } };
  }
  try {
    await ensureDaemonStarted();
    const c: NomaClient | null = currentClient();
    if (!c) throw new NomaError('DAEMON_FAILED', 'The local Noma service is not running.');
    const data = await c.request(method, apiPath, payload.body, { timeoutMs: payload.timeoutMs ?? 30_000 });
    return { ok: true, data };
  } catch (e) {
    // One reconnect attempt when the daemon restarted in the background.
    const nerr = toNomaError(e);
    if (nerr.code === 'CONNECTION_FAILED' || nerr.code === 'UNAUTHORIZED') {
      try {
        const hadDaemon = svc.info !== null;
        svc.client = null;
        svc.info = null;
        await ensureDaemonStarted();
        const c2: NomaClient | null = currentClient();
        if (c2) {
          if (hadDaemon) notifyRendererDaemonReconnected();
          const data = await c2.request(method, apiPath, payload.body, { timeoutMs: payload.timeoutMs ?? 30_000 });
          return { ok: true, data };
        }
      } catch (retryError) {
        const r = toNomaError(retryError);
        return { ok: false, error: { code: r.code, message: r.message, hint: r.hint } };
      }
    }
    return { ok: false, error: { code: nerr.code, message: nerr.message, hint: nerr.hint } };
  }
}

function registerIpc(): void {
  ipcMain.handle('noma:request', (_e, payload: RequestPayload) => handleRequest(payload));

  ipcMain.handle('noma:update-state', () => updater.getState());
  ipcMain.handle('noma:update-interval', (_e, interval: unknown) => updater.setUpdateInterval(interval));
  ipcMain.handle('noma:update-check', () => updater.checkNow());
  ipcMain.handle('noma:update-open', (_e, kind: unknown) => updater.openUpdate(kind === 'page' ? 'page' : 'download'));

  ipcMain.handle('noma:repair-state', () => repair?.getState() ?? null);
  ipcMain.handle('noma:repair-start', () => (repair ? repair.startRepair() : null));

  // Terms and Privacy acceptance lives in the data folder. The local service and the phone remote
  // keep running while the desktop accept screen is shown, so accepting does not block them.
  ipcMain.handle('noma:legal-state', () => getLegalGateState(dataDir));
  ipcMain.handle('noma:legal-accept', () => {
    acceptLegalDocuments(dataDir);
    return getLegalGateState(dataDir);
  });

  ipcMain.handle('noma:data-plan', (_e, scope: unknown) => {
    const chosen: AppDataDeleteScope = scope === 'delete-all' ? 'delete-all' : 'reset';
    return currentDataDeletePlan(chosen);
  });
  ipcMain.handle('noma:data-delete', async (_e, payload: unknown): Promise<AppDataDeleteResult> => {
    const p = (payload ?? {}) as { scope?: unknown; confirm?: unknown; relaunch?: unknown };
    const scope: AppDataDeleteScope | null = p.scope === 'reset' || p.scope === 'delete-all' ? p.scope : null;
    if (!scope) {
      return { ok: false, scope: 'reset', message: 'The data delete choice is not valid. Nothing was deleted.', failed: [], restarting: false };
    }
    const expected = expectedDataDeleteConfirmation(scope);
    if (typeof p.confirm !== 'string' || p.confirm.trim().toUpperCase() !== expected) {
      return { ok: false, scope, message: `Type ${expected} to confirm. Nothing was deleted.`, failed: [], restarting: false };
    }
    let plan: AppDataDeletePlan;
    try {
      plan = currentDataDeletePlan(scope);
    } catch (e) {
      return {
        ok: false,
        scope,
        message: e instanceof Error ? e.message : 'Noma refused to delete these folders. Nothing was deleted.',
        failed: [],
        restarting: false,
      };
    }
    await stopDaemonForDataDelete();
    const result = await deleteNomaDataFolders(plan);
    if (!result.ok) {
      dataDeleteInProgress = false;
      return result;
    }
    const relaunch = p.relaunch !== false;
    if (relaunch) {
      result.restarting = true;
      result.message =
        scope === 'reset'
          ? 'Noma app data was reset. Noma will restart now.'
          : 'All Noma data was deleted. Noma will restart now.';
      setTimeout(() => {
        try {
          app.relaunch();
        } catch {
          // ignore
        }
        app.exit(0);
      }, 1400);
    } else {
      result.message = scope === 'reset' ? 'Noma app data was reset.' : 'All Noma data was deleted.';
    }
    return result;
  });

  ipcMain.handle('noma:info', () => ({
    version: APP_VERSION,
    platform: process.platform,
    arch: process.arch,
    dataDir,
    daemonUrl: svc.info?.url ?? null,
    electron: process.versions.electron,
  }));

  ipcMain.handle('noma:reload-app', () => {
    mainWindow?.webContents.reload();
    return true;
  });

  ipcMain.handle('noma:open-logs', async () => {
    const dir = path.join(dataDir, 'logs', 'application');
    try {
      await fsp.mkdir(dir, { recursive: true });
    } catch {
      // ignore
    }
    return shell.openPath(dir);
  });

  ipcMain.handle('noma:dialog', async (_e, opts: { type: 'folder' | 'file'; title?: string; filters?: Array<{ name: string; extensions: string[] }> }) => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: opts?.title,
      properties: opts?.type === 'folder' ? ['openDirectory', 'createDirectory'] : ['openFile'],
      filters: opts?.type === 'file' ? opts.filters : undefined,
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });

  ipcMain.handle('noma:open-path', async (_e, target: string) => {
    if (typeof target !== 'string' || !path.isAbsolute(target)) return 'That path is not valid.';
    return shell.openPath(target);
  });

  ipcMain.handle('noma:show-in-folder', (_e, target: string) => {
    if (typeof target === 'string' && path.isAbsolute(target)) shell.showItemInFolder(target);
  });

  ipcMain.handle('noma:open-external', async (_e, url: string) => {
    if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('noma:copy', (_e, text: string) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  ipcMain.handle('noma:notify', (_e, payload: { title: string; body?: string }) => {
    if (Notification.isSupported()) {
      new Notification({ title: String(payload?.title ?? 'Noma'), body: String(payload?.body ?? '') }).show();
    }
    return true;
  });

  ipcMain.handle('noma:upload', async (_e, payload: { serverId: string; dirPath: string; fileName: string; filePath: string }) => {
    try {
      await ensureDaemonStarted();
      const c: NomaClient | null = currentClient();
      if (!c) throw new NomaError('DAEMON_FAILED', 'The local Noma service is not running.');
      const res = await c.uploadFile(String(payload.serverId), String(payload.dirPath), String(payload.fileName), String(payload.filePath));
      return { ok: true, data: res };
    } catch (e) {
      const nerr = toNomaError(e);
      return { ok: false, error: { code: nerr.code, message: nerr.message, hint: nerr.hint } };
    }
  });

  ipcMain.handle('noma:upload-world', async (_e, payload: { serverId: string; folder: string; archiveFile: string }) => {
    try {
      await ensureDaemonStarted();
      const c: NomaClient | null = currentClient();
      if (!c) throw new NomaError('DAEMON_FAILED', 'The local Noma service is not running.');
      const res = await c.uploadWorldArchive(String(payload.serverId), String(payload.folder), String(payload.archiveFile));
      return { ok: true, data: res };
    } catch (e) {
      const nerr = toNomaError(e);
      return { ok: false, error: { code: nerr.code, message: nerr.message, hint: nerr.hint } };
    }
  });

  ipcMain.handle('noma:download', async (_e, payload: { apiPath: string; defaultName: string }) => {
    if (!mainWindow) return { ok: false, message: 'No window.' };
    const apiPath = String(payload?.apiPath ?? '');
    if (!apiPath.startsWith('/api/') || apiPath.includes('..')) return { ok: false, message: 'The request is not valid.' };
    const result = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(app.getPath('downloads'), path.basename(String(payload.defaultName || 'file'))) });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      await ensureDaemonStarted();
      const c: NomaClient | null = currentClient();
      if (!c) throw new NomaError('DAEMON_FAILED', 'The local Noma service is not running.');
      await c.downloadToFile(apiPath, result.filePath);
      return { ok: true, path: result.filePath };
    } catch (e) {
      const nerr = toNomaError(e);
      return { ok: false, message: nerr.message, hint: nerr.hint };
    }
  });
}

function windowIcon(): string | undefined {
  const iconFile = path.join(app.getAppPath(), 'assets', 'icon.png');
  return fs.existsSync(iconFile) ? iconFile : undefined;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0e1116',
    title: 'Noma Server Manager',
    icon: windowIcon(),
    show: false,
    webPreferences: {
      preload: distPath('preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  // Show as soon as the first paint is ready, and at the latest after 2.5 s so the window is never
  // left hidden when the renderer is slow.
  const showTimer = setTimeout(() => {
    if (mainWindow && !mainWindow.isVisible()) mainWindow.show();
  }, 2500);
  mainWindow.once('ready-to-show', () => {
    clearTimeout(showTimer);
    mainWindow?.show();
  });
  mainWindow.on('closed', () => {
    clearTimeout(showTimer);
    mainWindow = null;
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, description, url) => {
    logDesktopError(`Renderer failed to load (${code} ${description}): ${url}`);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    logDesktopError(`Renderer process stopped: ${details.reason} (exit code ${details.exitCode})`);
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.NOMA_DEV_URL;
    const allowed = (devUrl && url.startsWith(devUrl)) || url.startsWith('file://');
    if (!allowed) {
      event.preventDefault();
      if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    }
  });

  if (process.env.NOMA_SMOKE_DIR) {
    mainWindow.webContents.on('console-message', (...args: unknown[]) => {
      const details = args[0] as { level?: string; message?: string } | undefined;
      const level = typeof details?.level === 'string' ? details.level : String(args[1] ?? '');
      const message = typeof details?.message === 'string' ? details.message : String(args[2] ?? '');
      if (/error|warn/i.test(level)) smokeErrors.push(message.slice(0, 400));
    });
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => void runSmoke(process.env.NOMA_SMOKE_DIR!), 1800);
    });
  }

  const devUrl = process.env.NOMA_DEV_URL;
  const indexFile = distPath('..', 'renderer', 'index.html');
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else if (fs.existsSync(indexFile)) {
    void mainWindow.loadFile(indexFile);
  } else {
    void mainWindow.loadURL(`data:text/html,<h2 style="font-family:sans-serif;padding:24px">The Noma interface is not built yet. Run "npm run build" first.</h2>`);
  }
}

app.whenReady().then(() => {
  // Lets Windows group the window under the app's own taskbar identity and icon.
  if (process.platform === 'win32') app.setAppUserModelId('com.noma.servermanager');
  repair = new AppRepair({
    dataDir,
    currentVersion: APP_VERSION,
    getWindow: () => mainWindow,
    localAppData: localAppDataDir(),
    installDir: path.dirname(app.getPath('exe')),
    appExe: app.getPath('exe'),
    isPackaged: app.isPackaged,
    isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    appPid: process.pid,
  });
  setupMenu();
  registerIpc();
  // Open the window first so the React interface mounts immediately. The local service starts in
  // the background; the interface shows its own loading state and a retry option on errors.
  createWindow();
  // Update check runs in the background and never blocks the window or the local service.
  updater.start();
  repair.start();
  void ensureDaemonStarted().catch((e) => {
    const nerr = toNomaError(e);
    logDesktopError(`Local service start failed: ${nerr.message}${nerr.hint ? ` (${nerr.hint})` : ''}`);
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  updater.stop();
  repair?.stop();
  eventsController?.abort();
});

// Never let the main process die silently on an unexpected rejection.
process.on('unhandledRejection', (reason) => {
  logDesktopError(String(reason));
});

void fsp;
