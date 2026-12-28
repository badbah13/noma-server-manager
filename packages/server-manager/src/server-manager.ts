import { EventEmitter } from 'node:events';
import * as fsSync from 'node:fs';
import fs from 'node:fs/promises';
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
  NomaError,
  SERVER_TYPE_LABELS,
  err,
  errorMessage,
  formatBytes,
  generateId,
  isModdedType,
  isPathInside,
  isPluginType,
  maskSecret,
  validateAutoBackup,
  validateCrashRestartSettings,
  validateDiscordWebhook,
  validateEnv,
  validateJvmArgs,
  validateMcVersion,
  validateMemoryMb,
  validateMinecraftCommand,
  validatePlayerName,
  validateUuid,
  validatePort,
  validateRestartEveryHours,
  validateServerName,
  validateServerType,
  validateShutdownTimeout,
  validateStartupArgs,
  type ActivityLogRecord,
  type AppSettings,
  type BackupRecord,
  type BackupRestoreResult,
  type ConsoleLine,
  type CrashInfo,
  type DiagnosticsReport,
  type DiscordSettingsView,
  type HealthCheck,
  type ImportDetection,
  type ImportInput,
  type InstallProgress,
  type JavaRuntime,
  type MetricSample,
  type ModRecord,
  type NetworkInfo,
  type NomaEvent,
  type NomaMeta,
  type NotificationRecord,
  type NotificationType,
  type PlayerAction,
  type PlayerEntry,
  type PluginRecord,
  type ProfileInput,
  type PropertiesView,
  type RuntimeInstallResult,
  type RuntimeSnapshot,
  type ScheduleTask,
  type ServerCreateInput,
  type ServerProfile,
  type ServerRecord,
  type ServerSummary,
  type ServerUpdateInput,
  type SystemInfo,
  type UpdateApplyResult,
  type UpdateCheckResult,
  type UpdateCandidate,
  type WorldInfo,
  type ExternalAccessView,
  type ConnectivityTestResult,
  type ConnectivitySettings,
} from '@noma/shared';
import { Database, runMigrations } from '@noma/database';
import {
  detectJavaRuntimes,
  evaluateJavaCompatibility,
  installTemurinRuntime,
  inspectJava,
  pickRuntimeFor,
  requiredJavaMajorFor,
} from '@noma/java';
import {
  assertBackupDirOutsideServer,
  createBackupArchive,
  restoreBackupArchive,
  selectBackupsToPrune,
} from '@noma/backups';
import {
  JsonCache,
  buildLaunchCommand,
  buildPlayerCommand,
  cleanPlayerReason,
  buildPlayerEntries,
  buildPropertiesView,
  defaultContext,
  detectServer,
  ensureEulaText,
  findArgsFile,
  initialProperties,
  installServerSoftware,
  isEulaAcceptedText,
  parsePropertiesText,
  readMeta,
  scanMods,
  scanPlugins,
  deletePlayerDataFiles,
  editPlayerInventoryFile,
  readPlayerInventoryFile,
  resolvePlayerDataLayout,
  type InventoryChange,
  type InventorySlot,
  type PlayerConsoleAction,
  setPropertiesText,
  validatePropertyValue,
  type ProviderContext,
} from '@noma/minecraft';
import {
  assertStoppedForWorldChange,
  deleteWorld as deleteWorldFolder,
  listWorlds,
  renameWorld as renameWorldFolder,
  replaceWorldFromArchive,
  EDITABLE_CONFIG_FILES,
  readConfigFile,
  writeConfigFile,
  type EditableConfigFile,
} from './files';
import { AppLogger } from './logger';
import { ensureAppDirs, getAppPaths, resolveDataDir, safeMaxMemoryMb, slugifyServerName, type AppPaths } from './paths';
import { SecretBox } from './secrets';
import { Store } from './store';
import { parseConsoleLine, analyzeCrash, formatLogFileLine, parseLogFileLine } from './console';
import { NotificationService } from './notifications';
import { Scheduler } from './scheduler';
import { ContentManager } from './content-manager';
import { UpdateService } from './updates';
import { ProcessMetricsSampler, getDirectorySize, getDiskSpace, readHostNetworkBytes } from './metrics';
import { spawnJavaServer, terminateProcessTree, writeToProcess } from './process';
import { readLatestCrashReport, runHealthChecks, formatDiagnosticsReport } from './health';
import { listServerPresets, type ServerPreset } from './presets';
import { ExternalAccessService } from './connectivity/external-access';
import { isPortListening } from './connectivity/local-net';
import { validateProbeUrl } from './connectivity/probe';
import { validateProviderUrl } from './connectivity/public-ip';
import { parseRelayUrl } from './connectivity/tunnel/agent';
import type { TunnelProvider } from './connectivity/tunnel/provider';

/** Removes the log timestamp and thread prefix from a server console reply line. */
function cleanConsoleReply(text: string): string {
  let out = text.trim();
  for (let i = 0; i < 3; i++) {
    const next = out.replace(/^\[[^\]]*\]\s*:?\s*/, '').trim();
    if (next === out) break;
    out = next;
  }
  return out.replace(/^:\s*/, '').trim();
}

const MAX_CONSOLE_LINES = 5000;
const CONSOLE_LOG_ROTATE_BYTES = 10 * 1024 * 1024;

export interface ExternalAccessOverrides {
  /** Set to false to stop the periodic public IP check (tests). */
  autoRefreshPublicIp?: boolean;
  fetchImpl?: typeof fetch;
  firewallDetect?: (port: number, options?: { protocol?: 'tcp' | 'udp' }) => Promise<import('@noma/shared').FirewallStatus>;
  firewallCreate?: (port: number, options?: { protocol?: 'tcp' | 'udp' }) => Promise<{ ruleName: string }>;
  listenCheck?: (port: number, host?: string, timeoutMs?: number, protocol?: 'tcp' | 'udp') => Promise<boolean>;
  providers?: TunnelProvider[];
}

export interface ServerManagerOptions {
  dataDir?: string;
  wasmPath?: string;
  appVersion?: string;
  isPackaged?: boolean;
  providerContext?: ProviderContext;
  skipScheduler?: boolean;
  /** Test hooks for external access (real network code runs by default). */
  externalAccess?: ExternalAccessOverrides;
}

interface RuntimeState {
  snapshot: RuntimeSnapshot;
  process: ChildProcess | null;
  stopRequested: boolean;
  wasReady: boolean;
  stopTimer: NodeJS.Timeout | null;
  restartTimer: NodeJS.Timeout | null;
  sampler: ProcessMetricsSampler | null;
  metricsTimer: NodeJS.Timeout | null;
  statusTimer: NodeJS.Timeout | null;
  console: ConsoleLine[];
  nextSeq: number;
  exitWaiters: Array<() => void>;
  crashHistory: number[];
  cpuPercent: number | null;
  ramMb: number | null;
  diskBytes: number | null;
  diskCheckedAt: number;
  diskFreeBytes: number | null;
  lastDiskWarningAt: number;
  lastSample: MetricSample;
  metricWrites: number;
  installPromise: Promise<void> | null;
  playerRefreshTimer: NodeJS.Timeout | null;
  logLinesSinceRotateCheck: number;
  consoleListeners: Set<(line: ConsoleLine) => void>;
  backupInProgress: boolean;
  stoppingPromise: Promise<void> | null;
}

function newRuntime(serverId: string): RuntimeState {
  return {
    snapshot: {
      serverId,
      status: 'stopped',
      pid: null,
      startedAt: null,
      stoppedAt: null,
      ready: false,
      playersOnline: [],
      playersMax: null,
      tps: null,
      cpuPercent: null,
      ramMb: null,
      uptimeSeconds: null,
      restartAt: null,
      restartReason: null,
      lastError: null,
      crash: null,
      consoleSeq: 0,
      installing: false,
      installMessage: null,
    },
    process: null,
    stopRequested: false,
    wasReady: false,
    stopTimer: null,
    restartTimer: null,
    sampler: null,
    metricsTimer: null,
    statusTimer: null,
    console: [],
    nextSeq: 1,
    exitWaiters: [],
    crashHistory: [],
    cpuPercent: null,
    ramMb: null,
    diskBytes: null,
    diskCheckedAt: 0,
    diskFreeBytes: null,
    lastDiskWarningAt: 0,
    lastSample: { ts: 0, cpuPercent: null, ramMb: null, diskMb: null, players: null, tps: null, uptimeSec: null },
    metricWrites: 0,
    installPromise: null,
    playerRefreshTimer: null,
    logLinesSinceRotateCheck: 0,
    consoleListeners: new Set(),
    backupInProgress: false,
    stoppingPromise: null,
  };
}

export function checkPortFree(port: number, protocol: 'tcp' | 'udp' = 'tcp'): Promise<{ free: boolean; message: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: { free: boolean; message: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const onError = (e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE') done({ free: false, message: `${protocol.toUpperCase()} port ${port} is already in use by another program.` });
      else if (e.code === 'EACCES') done({ free: false, message: `Port ${port} needs administrator rights on this computer.` });
      else done({ free: false, message: `Port ${port} cannot be used: ${e.message}` });
    };
    if (protocol === 'udp') {
      const srv = dgram.createSocket({ type: 'udp4', reuseAddr: false });
      srv.once('error', (e) => {
        try { srv.close(); } catch { /* ignore */ }
        onError(e as NodeJS.ErrnoException);
      });
      srv.bind({ port, address: '0.0.0.0', exclusive: true }, () => {
        srv.close(() => done({ free: true, message: `UDP port ${port} is available.` }));
      });
      return;
    }
    const srv = net.createServer();
    srv.unref();
    srv.once('error', onError);
    srv.once('listening', () => {
      srv.close(() => done({ free: true, message: `Port ${port} is available.` }));
    });
    try {
      srv.listen({ port, host: '0.0.0.0', exclusive: true });
    } catch (e) {
      done({ free: false, message: `Port ${port} cannot be used: ${errorMessage(e)}` });
    }
  });
}

function cloneSnapshot(s: RuntimeSnapshot): RuntimeSnapshot {
  return { ...s, playersOnline: [...s.playersOnline], crash: s.crash ? { ...s.crash, details: [...s.crash.details], tail: [...s.crash.tail] } : null };
}

/**
 * The Noma server manager: owns server records, processes, consoles, backups, players, configuration,
 * schedules and monitoring. Used by the local daemon (desktop + CLI) and by the remote agent.
 */
export class ServerManager extends EventEmitter {
  readonly paths: AppPaths;
  readonly logger: AppLogger;
  readonly store: Store;
  readonly providerContext: ProviderContext;
  readonly scheduler: Scheduler;
  readonly content: ContentManager;
  readonly updates: UpdateService;
  readonly externalAccess: ExternalAccessService;
  readonly appVersion: string;
  readonly isPackaged: boolean;
  readonly dataDir: string;
  private readonly db: Database;
  private readonly secretBox: SecretBox;
  private readonly notifications: NotificationService;
  private readonly runtimes = new Map<string, RuntimeState>();
  private closed = false;
  private shuttingDown = false;

  private constructor(deps: {
    paths: AppPaths;
    logger: AppLogger;
    db: Database;
    store: Store;
    secretBox: SecretBox;
    providerContext: ProviderContext;
    appVersion: string;
    isPackaged: boolean;
    externalAccess: ExternalAccessOverrides;
  }) {
    super();
    this.paths = deps.paths;
    this.logger = deps.logger;
    this.db = deps.db;
    this.store = deps.store;
    this.secretBox = deps.secretBox;
    this.providerContext = deps.providerContext;
    this.appVersion = deps.appVersion;
    this.isPackaged = deps.isPackaged;
    this.dataDir = deps.paths.dataDir;
    this.scheduler = new Scheduler(this);
    this.content = new ContentManager(this);
    this.updates = new UpdateService(this);
    this.externalAccess = new ExternalAccessService(
      {
        logger: this.logger,
        store: this.store,
        secretBox: this.secretBox,
        getServer: (id) => this.getServer(id),
        getSettings: () => this.getSettings(),
        getRuntime: (id) => this.getRuntime(id),
        listServerIds: () => this.store.listServers().map((s) => s.id),
        activity: (type, message, serverId = null, meta) => this.activity(type, message, serverId, meta),
        emitExternal: (serverId, reason) => this.emitEvent({ type: 'external', data: { serverId, reason } }),
        fetchImpl: deps.externalAccess.fetchImpl,
        autoRefreshPublicIp: deps.externalAccess.autoRefreshPublicIp,
        firewallDetect: deps.externalAccess.firewallDetect,
        firewallCreate: deps.externalAccess.firewallCreate,
        listenCheck: deps.externalAccess.listenCheck,
      },
      deps.externalAccess.providers,
    );
    this.notifications = new NotificationService({
      store: { insertNotification: (n) => this.store.insertNotification(n), getSettings: () => this.store.getSettings() },
      logger: this.logger,
      sink: {
        onNotification: (record: NotificationRecord) => this.emitEvent({ type: 'notification', data: record }),
        onDiscordError: (message: string) => {
          this.logger.warn('discord', message);
        },
      },
      getWebhook: () => this.getDiscordWebhook(),
    });
  }

  static async create(options: ServerManagerOptions = {}): Promise<ServerManager> {
    const dataDir = path.resolve(options.dataDir ?? resolveDataDir());
    const paths = getAppPaths(dataDir);
    await ensureAppDirs(paths);
    const logger = new AppLogger(paths.appLogsDir, process.env.NOMA_DEBUG ? 'debug' : 'info');
    const db = await Database.open(paths.dbFile, { wasmPath: options.wasmPath });
    const migration = runMigrations(db);
    if (migration.applied.length > 0) {
      logger.info('database', `Applied database migrations: ${migration.applied.join(', ')} (schema ${migration.current})`);
    }
    const store = new Store(db);
    const secretBox = await SecretBox.open(paths.secretsKeyFile);
    const providerContext: ProviderContext = options.providerContext ?? {
      cache: new JsonCache(path.join(paths.cacheDir, 'metadata')),
    };
    const manager = new ServerManager({
      paths,
      logger,
      db,
      store,
      secretBox,
      providerContext,
      appVersion: options.appVersion ?? '1.0.3',
      isPackaged: options.isPackaged ?? false,
      externalAccess: options.externalAccess ?? {},
    });
    await manager.init(options.skipScheduler ?? false);
    logger.info('manager', `Noma Server Manager ${manager.appVersion} started`, { dataDir });
    return manager;
  }

  private async init(skipScheduler: boolean): Promise<void> {
    for (const server of this.store.listServers()) {
      const state = newRuntime(server.id);
      state.snapshot.lastError = null;
      this.runtimes.set(server.id, state);
      await this.preloadConsole(server.id);
    }
    this.externalAccess.start();
    if (!skipScheduler) this.scheduler.start();
    // Optional auto-start on boot: start the chosen servers (off by default).
    const settings = this.store.getSettings();
    if (settings.autoStartOnBoot && Array.isArray(settings.autoStartServerIds)) {
      for (const id of settings.autoStartServerIds) {
        void this.startServer(id).catch((e) => this.logger.warn('autostart', `Could not auto-start ${id}: ${errorMessage(e)}`));
      }
    }
  }

  private async preloadConsole(serverId: string): Promise<void> {
    const state = this.runtimes.get(serverId);
    if (!state) return;
    const logFile = this.consoleLogPath(serverId);
    try {
      const st = await fs.stat(logFile);
      const readSize = Math.min(st.size, 256 * 1024);
      const handle = await fs.open(logFile, 'r');
      const buffer = Buffer.alloc(readSize);
      try {
        await handle.read(buffer, 0, readSize, st.size - readSize);
      } finally {
        await handle.close();
      }
      let text = buffer.toString('utf8');
      if (readSize < st.size) {
        const firstNewline = text.indexOf('\n');
        if (firstNewline !== -1) text = text.slice(firstNewline + 1);
      }
      const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '').slice(-500);
      for (const fileLine of lines) {
        const parsed = parseLogFileLine(fileLine);
        const analyzed = parseConsoleLine(parsed.raw, 'stdout');
        state.console.push({
          seq: state.nextSeq++,
          ts: parsed.ts,
          level: analyzed.level,
          stream: 'stdout',
          text: analyzed.text,
          raw: parsed.raw,
        });
      }
      if (state.console.length > MAX_CONSOLE_LINES) state.console.splice(0, state.console.length - MAX_CONSOLE_LINES);
      state.snapshot.consoleSeq = state.nextSeq - 1;
    } catch {
      // No previous console log.
    }
  }

  private consoleLogPath(serverId: string): string {
    return path.join(this.paths.serverLogsDir, `${serverId}.log`);
  }

  // ------------------------------------------------------------------ events

  emitEvent(event: NomaEvent): void {
    try {
      this.emit('event', event);
    } catch (e) {
      this.logger.warn('events', `Event listener failed: ${errorMessage(e)}`);
    }
  }

  private emitStatus(serverId: string): void {
    const state = this.runtimes.get(serverId);
    if (!state) return;
    this.emitEvent({ type: 'server:status', data: cloneSnapshot(state.snapshot) });
  }

  activity(type: string, message: string, serverId: string | null = null, meta?: Record<string, unknown>): ActivityLogRecord | null {
    try {
      const record = this.store.addActivity(type, message, serverId, meta);
      this.emitEvent({ type: 'activity', data: record });
      return record;
    } catch (e) {
      this.logger.warn('activity', `Could not record activity: ${errorMessage(e)}`);
      return null;
    }
  }

  notify(input: { type: NotificationType; title: string; body?: string; serverId?: string | null; serverName?: string }): NotificationRecord | null {
    return this.notifications.notify(input);
  }

  // ------------------------------------------------------------------ settings

  getSettings(): AppSettings {
    return this.store.getSettings();
  }

  updateSettings(patch: Record<string, unknown>): AppSettings {
    const current = this.store.getSettings();
    const next: AppSettings = { ...current, notifications: { ...current.notifications } };
    if (patch.theme !== undefined) {
      const allowed = ['dark', 'light', 'system', 'midnight', 'amoled', 'high-contrast'];
      if (typeof patch.theme !== 'string' || !allowed.includes(patch.theme)) throw err.invalid('Choose a valid theme.');
      next.theme = patch.theme as AppSettings['theme'];
    }
    if (patch.accentColor !== undefined) {
      if (patch.accentColor === null || patch.accentColor === '') {
        next.accentColor = null;
      } else {
        const allowedAccents = ['copper', 'blue', 'green', 'purple', 'red', 'teal'];
        if (typeof patch.accentColor !== 'string' || !allowedAccents.includes(patch.accentColor)) throw err.invalid('Choose a valid accent color.');
        next.accentColor = patch.accentColor;
      }
    }
    if (patch.animationIntensity !== undefined) {
      if (patch.animationIntensity !== 'full' && patch.animationIntensity !== 'reduced' && patch.animationIntensity !== 'off' && patch.animationIntensity !== 'system') {
        throw err.invalid('Choose a valid animation level.');
      }
      next.animationIntensity = patch.animationIntensity;
    }
    if (patch.reduceMotion !== undefined) next.reduceMotion = Boolean(patch.reduceMotion);
    if (patch.followSystemTheme !== undefined) next.followSystemTheme = Boolean(patch.followSystemTheme);
    if (patch.fontFamily !== undefined) {
      if (typeof patch.fontFamily !== 'string' || !['sans', 'rounded', 'mono'].includes(patch.fontFamily)) throw err.invalid('Choose a valid font.');
      next.fontFamily = patch.fontFamily;
    }
    if (patch.consoleFontFamily !== undefined) {
      if (typeof patch.consoleFontFamily !== 'string' || !['mono', 'sans'].includes(patch.consoleFontFamily)) throw err.invalid('Choose a valid console font.');
      next.consoleFontFamily = patch.consoleFontFamily;
    }
    if (patch.textScale !== undefined) {
      const n = Number(patch.textScale);
      if (![90, 100, 110, 125, 150].includes(n)) throw err.invalid('Choose a valid text size.');
      next.textScale = n;
    }
    if (patch.customThemes !== undefined) {
      if (!Array.isArray(patch.customThemes)) throw err.invalid('Custom themes are not valid.');
      const clean: AppSettings['customThemes'] = [];
      for (const t of patch.customThemes) {
        if (!t || typeof t !== 'object') throw err.invalid('Custom themes are not valid.');
        const theme = t as Record<string, unknown>;
        if (typeof theme.id !== 'string' || theme.id.length === 0 || theme.id.length > 64) throw err.invalid('Custom theme id is not valid.');
        if (typeof theme.name !== 'string' || theme.name.trim().length === 0 || theme.name.length > 60) throw err.invalid('Custom theme name is not valid.');
        if (!theme.colors || typeof theme.colors !== 'object') throw err.invalid('Custom theme colors are not valid.');
        const colors = theme.colors as Record<string, unknown>;
        const required = ['background', 'panel', 'text', 'accent', 'border', 'success', 'warning', 'error'];
        for (const key of required) {
          if (typeof colors[key] !== 'string' || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(colors[key] as string)) throw err.invalid('Custom theme colors are not valid.');
        }
        clean.push({ id: theme.id, name: theme.name.trim(), colors: colors as unknown as AppSettings['customThemes'][number]['colors'] });
      }
      next.customThemes = clean;
    }
    if (patch.activeCustomThemeId !== undefined) {
      if (patch.activeCustomThemeId === null || patch.activeCustomThemeId === '') next.activeCustomThemeId = null;
      else if (typeof patch.activeCustomThemeId !== 'string') throw err.invalid('Custom theme id is not valid.');
      else next.activeCustomThemeId = patch.activeCustomThemeId;
    }
    if (patch.notifications !== undefined) {
      if (typeof patch.notifications !== 'object' || patch.notifications === null) throw err.invalid('Notification settings are not valid.');
      for (const [key, value] of Object.entries(patch.notifications as Record<string, unknown>)) {
        if (key in next.notifications) next.notifications[key as NotificationType] = Boolean(value);
      }
    }
    if (patch.defaultJavaPath !== undefined) {
      if (patch.defaultJavaPath === null || patch.defaultJavaPath === '') next.defaultJavaPath = null;
      else {
        const rt = awaitlessJavaPath(patch.defaultJavaPath);
        next.defaultJavaPath = rt;
      }
    }
    if (patch.defaultBackupDirectory !== undefined) {
      next.defaultBackupDirectory = this.validateBackupDirectory(patch.defaultBackupDirectory);
    }
    if (patch.maxUploadBytes !== undefined) {
      const n = Number(patch.maxUploadBytes);
      if (!Number.isInteger(n) || n < 1024 * 1024 || n > 2 * 1024 * 1024 * 1024) throw err.invalid('The upload limit must be between 1 MB and 2 GB.');
      next.maxUploadBytes = n;
    }
    if (patch.lanInterface !== undefined) {
      if (patch.lanInterface !== null && typeof patch.lanInterface !== 'string') throw err.invalid('The network interface is not valid.');
      next.lanInterface = patch.lanInterface || null;
    }
    if (patch.setupCompleted !== undefined) next.setupCompleted = Boolean(patch.setupCompleted);
    if (patch.lastServerId !== undefined) next.lastServerId = typeof patch.lastServerId === 'string' ? patch.lastServerId : null;
    if (patch.diskLowThresholdMb !== undefined) {
      const n = Number(patch.diskLowThresholdMb);
      if (!Number.isInteger(n) || n < 100 || n > 1_000_000) throw err.invalid('The low disk warning level must be between 100 MB and 1000000 MB.');
      next.diskLowThresholdMb = n;
    }
    if (patch.publicIpProviders !== undefined) {
      if (!Array.isArray(patch.publicIpProviders) || patch.publicIpProviders.length === 0 || patch.publicIpProviders.length > 6) {
        throw err.invalid('Provide one to six public IP service addresses.');
      }
      const clean: string[] = [];
      for (const item of patch.publicIpProviders) {
        if (typeof item !== 'string') throw err.invalid('Public IP service addresses must be text.');
        try {
          validateProviderUrl(item.trim());
        } catch (e) {
          throw err.invalid(errorMessage(e), 'For example https://api.ipify.org (plain text or JSON with an ip field).');
        }
        clean.push(item.trim());
      }
      next.publicIpProviders = clean;
    }
    if (patch.connectivityProbeUrl !== undefined) {
      if (patch.connectivityProbeUrl === null || patch.connectivityProbeUrl === '') next.connectivityProbeUrl = null;
      else if (typeof patch.connectivityProbeUrl !== 'string') throw err.invalid('The probe address is not valid.');
      else {
        try {
          validateProbeUrl(patch.connectivityProbeUrl.trim());
        } catch (e) {
          throw err.invalid(errorMessage(e));
        }
        next.connectivityProbeUrl = patch.connectivityProbeUrl.trim().replace(/\/+$/, '');
      }
    }
    if (patch.tunnelRelayUrl !== undefined) {
      if (patch.tunnelRelayUrl === null || patch.tunnelRelayUrl === '') next.tunnelRelayUrl = null;
      else if (typeof patch.tunnelRelayUrl !== 'string') throw err.invalid('The relay address is not valid.');
      else {
        try {
          parseRelayUrl(patch.tunnelRelayUrl.trim());
        } catch (e) {
          throw err.invalid(errorMessage(e));
        }
        next.tunnelRelayUrl = patch.tunnelRelayUrl.trim();
      }
    }
    if (patch.ipCheckIntervalMinutes !== undefined) {
      const n = Number(patch.ipCheckIntervalMinutes);
      if (!Number.isInteger(n) || n < 1 || n > 1440) throw err.invalid('The IP check interval must be between 1 and 1440 minutes.');
      next.ipCheckIntervalMinutes = n;
    }
    if (patch.autoStartOnBoot !== undefined) {
      next.autoStartOnBoot = Boolean(patch.autoStartOnBoot);
    }
    if (patch.autoStartServerIds !== undefined) {
      if (!Array.isArray(patch.autoStartServerIds)) throw err.invalid('The auto-start server list is not valid.');
      const ids: string[] = [];
      for (const item of patch.autoStartServerIds) {
        if (typeof item !== 'string') throw err.invalid('The auto-start server list is not valid.');
        ids.push(item);
      }
      next.autoStartServerIds = ids;
    }
    if (patch.tourCompleted !== undefined) {
      next.tourCompleted = Boolean(patch.tourCompleted);
    }
    if (patch.remoteEnabled !== undefined) {
      next.remoteEnabled = Boolean(patch.remoteEnabled);
    }
    if (patch.remotePasscode !== undefined) {
      const raw = typeof patch.remotePasscode === 'string' ? patch.remotePasscode.trim() : '';
      if (raw !== '' && !/^[0-9]{6}$/.test(raw)) throw err.invalid('The remote passcode must be exactly 6 digits.');
      next.remotePasscode = raw;
      // No passcode means no remote access at all.
      if (raw === '') next.remoteEnabled = false;
    }
    if (next.remoteEnabled && !/^[0-9]{6}$/.test(next.remotePasscode)) {
      throw err.invalid('Set a 6-digit remote passcode before turning on remote access.');
    }
    if (patch.remoteLockedUntil !== undefined) {
      const n = Number(patch.remoteLockedUntil);
      next.remoteLockedUntil = Number.isFinite(n) && n > 0 ? n : 0;
    }
    if (patch.remotePort !== undefined) {
      const n = Number(patch.remotePort);
      if (!Number.isInteger(n) || n < 1024 || n > 65535) throw err.invalid('The remote port must be between 1024 and 65535.');
      next.remotePort = n;
    }
    this.store.saveSettings(next);
    this.emitEvent({ type: 'settings', data: next });
    this.externalAccess.onSettingsChanged();
    return next;
  }

  private validateBackupDirectory(input: unknown): string | null {
    if (input === null || input === undefined || input === '') return null;
    if (typeof input !== 'string' || input.includes('\0') || input.length > 500) throw err.invalid('The backup folder is not valid.');
    if (!path.isAbsolute(input)) throw err.invalid('The backup folder must be a full path.', 'Use the folder picker to choose a folder.');
    const resolved = path.resolve(input);
    if (resolved === path.parse(resolved).root) throw err.invalid('The root of a drive cannot be used as backup folder.');
    for (const server of this.store.listServers()) {
      assertBackupDirOutsideServer(server.dir, resolved);
    }
    return resolved;
  }

  private async validateCustomBackupDirectory(input: unknown, serverDir: string): Promise<string | null> {
    if (input === null || input === undefined || input === '') return null;
    if (typeof input !== 'string' || input.includes('\0') || input.length > 500) throw err.invalid('The backup folder is not valid.');
    if (!path.isAbsolute(input)) throw err.invalid('The backup folder must be a full path.', 'Use the folder picker to choose a folder.');
    const resolved = path.resolve(input);
    if (resolved === path.parse(resolved).root) throw err.invalid('The root of a drive cannot be used as backup folder.');
    assertBackupDirOutsideServer(serverDir, resolved);
    return resolved;
  }

  getDiscordWebhook(): string | null {
    const stored = this.store.getRawSetting('discord.webhook.enc');
    if (!stored) return null;
    try {
      return this.secretBox.decrypt(stored);
    } catch (e) {
      this.logger.warn('discord', `Stored webhook could not be read: ${errorMessage(e)}`);
      return null;
    }
  }

  getDiscordSettings(): DiscordSettingsView {
    const webhook = this.getDiscordWebhook();
    if (!webhook) return { configured: false, maskedUrl: null };
    return { configured: true, maskedUrl: maskWebhookUrl(webhook) };
  }

  setDiscordWebhook(url: unknown): DiscordSettingsView {
    if (url === null || url === '' || url === undefined) {
      this.store.deleteRawSetting('discord.webhook.enc');
      this.activity('discord_removed', 'Discord webhook removed');
      return this.getDiscordSettings();
    }
    const clean = validateDiscordWebhook(url);
    this.store.setRawSetting('discord.webhook.enc', this.secretBox.encrypt(clean));
    this.activity('discord_set', 'Discord webhook saved');
    return this.getDiscordSettings();
  }

  async testDiscordWebhook(): Promise<{ ok: boolean; message: string }> {
    const webhook = this.getDiscordWebhook();
    if (!webhook) throw new NomaError('NOT_FOUND', 'No Discord webhook is saved yet.', { hint: 'Paste a webhook URL from Discord first.' });
    await this.notifications.sendDiscordDirect(webhook, '✅ Noma Server Manager test message. Your webhook works.');
    return { ok: true, message: 'Test message sent to Discord.' };
  }

  getSystemInfo(): SystemInfo {
    const cpus = os.cpus();
    const totalMemoryMb = Math.floor(os.totalmem() / 1024 / 1024);
    return {
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      totalMemoryMb,
      freeMemoryMb: Math.floor(os.freemem() / 1024 / 1024),
      cpuCount: cpus.length,
      cpuModel: cpus[0]?.model?.trim() ?? 'Unknown CPU',
      dataDir: this.paths.dataDir,
      appVersion: this.appVersion,
      isPackaged: this.isPackaged,
      safeMaxMemoryMb: safeMaxMemoryMb(totalMemoryMb),
    };
  }

  async detectJava(): Promise<JavaRuntime[]> {
    const settings = this.store.getSettings();
    const extra: string[] = [this.paths.runtimesDir];
    return detectJavaRuntimes(extra);
  }

  async installJavaRuntime(major: number): Promise<RuntimeInstallResult> {
    if (![8, 11, 16, 17, 21, 25].includes(Number(major))) {
      throw err.invalid('That Java version is not offered for download. Choose Java 8, 17, 21 or 25.');
    }
    const runtime = await installTemurinRuntime(Number(major), this.paths.runtimesDir, (percent, message) => {
      this.emitEvent({ type: 'download', data: { kind: 'runtime', label: `Java ${major}`, percent, message } });
    });
    this.activity('java_installed', `Downloaded and installed Eclipse Temurin Java ${runtime.major}`);
    return { runtime, installed: true, message: `Java ${runtime.major} was installed.` };
  }

  // ------------------------------------------------------------------ runtime helpers

  private stateOf(serverId: string): RuntimeState {
    const state = this.runtimes.get(serverId);
    if (!state) throw err.notFound('Server');
    return state;
  }

  getRuntime(serverId: string): RuntimeSnapshot {
    return cloneSnapshot(this.stateOf(serverId).snapshot);
  }

  getServer(serverId: string): ServerRecord {
    if (typeof serverId !== 'string' || !/^[A-Za-z0-9_-]{4,80}$/.test(serverId)) throw err.notFound('Server');
    const server = this.store.getServer(serverId);
    if (!server) throw err.notFound('Server');
    return server;
  }

  listServers(): ServerRecord[] {
    return this.store.listServers();
  }

  listServerSummaries(): ServerSummary[] {
    return this.store.listServers().map((server) => {
      const backups = this.store.listBackups(server.id);
      return {
        server,
        runtime: this.getRuntime(server.id),
        latestBackupAt: backups[0]?.createdAt ?? null,
        updateAvailable: this.updates.hasCachedUpdate(server.id),
        externalAccess: this.externalAccess.getSummary(server),
      };
    });
  }

  // ------------------------------------------------------------------ server CRUD

  async createServer(input: ServerCreateInput): Promise<ServerRecord> {
    const name = validateServerName(input?.name);
    const type = validateServerType(input?.type);
    const mcVersion = validateMcVersion(input?.mcVersion);
    const defaultPort = type === 'bedrock' ? 19132 : 25565;
    const port = validatePort(input?.port ?? defaultPort);
    const safeMax = safeMaxMemoryMb();
    const memoryMb = validateMemoryMb(input?.memoryMb ?? 2048, safeMax);
    const jvmArgs = validateJvmArgs(input?.jvmArgs ?? []);
    const startupArgs = validateStartupArgs(input?.startupArgs ?? []);
    const env = validateEnv(input?.env ?? {});
    const shutdownTimeoutSeconds = validateShutdownTimeout(input?.shutdownTimeoutSeconds ?? 30);
    const eulaAccepted = Boolean(input?.eulaAccepted);

    // Java must exist and be compatible with this Minecraft version (Java editions only).
    let runtime: JavaRuntime | null = null;
    if (type !== 'bedrock') {
      try {
        runtime = await inspectJava(String(input?.javaPath ?? ''));
      } catch (e) {
        throw toJavaStartError(e, String(input?.javaPath ?? ''), 'The selected Java installation could not be used.');
      }
      const requiredMajor = await this.majorForVersion(mcVersion);
      const compat = evaluateJavaCompatibility(mcVersion, runtime.major, requiredMajor);
      if (!compat.compatible) {
        throw new NomaError('JAVA_INCOMPATIBLE', compat.message, {
          hint: `This server requires Java ${compat.requiredMajor}. You currently selected Java ${runtime.major} (${runtime.path}).`,
        });
      }
    }

    // Target folder
    let dir: string;
    if (input?.dir && input.dir.trim() !== '') {
      if (input.dir.includes('\0')) throw err.invalid('The server folder is not valid.');
      dir = path.resolve(input.dir);
    } else {
      dir = path.join(this.paths.serversDir, `${slugifyServerName(name)}-${generateId().slice(0, 4)}`);
    }
    if (dir === path.parse(dir).root) throw err.invalid('A drive root cannot be used as server folder.');
    for (const existing of this.store.listServers()) {
      if (isPathInside(existing.dir, dir) || isPathInside(dir, existing.dir)) {
        throw new NomaError('CONFLICT', `That folder overlaps with the server "${existing.name}".`, { hint: 'Each server needs its own folder.' });
      }
    }
    const existingDir = await fs.stat(dir).catch(() => null);
    if (existingDir) {
      if (!existingDir.isDirectory()) throw err.invalid('The server folder path is a file.');
      const entries = await fs.readdir(dir);
      if (entries.length > 0) {
        throw new NomaError('CONFLICT', `The folder "${dir}" is not empty.`, {
          hint: 'Choose an empty folder for a new server, or use "Import existing server" to add an existing server folder.',
        });
      }
    } else {
      try {
        await fs.mkdir(dir, { recursive: true });
      } catch (e) {
        throw new NomaError('INSTALL_FAILED', 'The server folder could not be created.', {
          hint: `Folder: ${dir}`,
          details: errorMessage(e),
        });
      }
    }

    const portCheck = await checkPortFree(port, type === 'bedrock' ? 'udp' : 'tcp');
    if (!portCheck.free) {
      throw new NomaError('PORT_IN_USE', portCheck.message, { hint: 'Choose another port or stop the program that uses this one.' });
    }

    const now = new Date().toISOString();
    const record: ServerRecord = {
      id: generateId('srv_'),
      name,
      type,
      mcVersion,
      loaderVersion: typeof input?.loaderVersion === 'string' && input.loaderVersion ? input.loaderVersion : null,
      build: typeof input?.build === 'string' && input.build ? input.build : null,
      dir,
      javaPath: runtime ? runtime.path : (typeof input?.javaPath === 'string' ? input.javaPath : ''),
      javaMajor: runtime ? runtime.major : null,
      edition: type === 'bedrock' ? 'bedrock' : 'java',
      transport: type === 'bedrock' ? 'udp' : 'tcp',
      memoryMb,
      jvmArgs,
      startupArgs,
      env,
      port,
      eulaAccepted,
      autoRestart: input?.autoRestart !== false,
      maxRestarts: 3,
      restartWindowMinutes: 10,
      restartDelaySeconds: 10,
      restartEveryHours: 0,
      shutdownTimeoutSeconds,
      autoBackup: { enabled: false, everyHours: 24, maxBackups: 10, directory: null },
      profileId: null,
      installed: false,
      createdAt: now,
      updatedAt: now,
      lastStartedAt: null,
      lastExitCode: null,
      lastExitAt: null,
      crashCount: 0,
      restartCount: 0,
      importSource: null,
    };
    this.store.insertServer(record);
    this.runtimes.set(record.id, newRuntime(record.id));
    this.logger.info('servers', `Created server record ${record.id} (${name}, ${type} ${mcVersion})`, { dir });
    this.activity('server_created', `Server "${name}" created (${SERVER_TYPE_LABELS[type]} ${mcVersion})`, record.id);
    this.emitEvent({ type: 'servers', data: { reason: 'created' } });
    return record;
  }

  /** Required Java major for a Minecraft version (uses the same table Mojang metadata confirmed). */
  private async majorForVersion(mcVersion: string): Promise<number> {
    return requiredJavaMajorFor(mcVersion);
  }

  /** Downloads and installs the server software for a server record. */
  async installServer(serverId: string): Promise<ServerRecord> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    if (state.snapshot.status === 'installing' || state.installPromise) {
      throw new NomaError('CONFLICT', 'The server is already being installed.');
    }
    if (['starting', 'online', 'stopping'].includes(state.snapshot.status)) {
      throw new NomaError('SERVER_ALREADY_RUNNING', 'Stop the server before reinstalling it.');
    }
    let runtime: JavaRuntime | null = null;
    if (server.type !== 'bedrock') {
      try {
        runtime = await inspectJava(server.javaPath);
      } catch (e) {
        throw toJavaStartError(e, server.javaPath, 'The server could not be installed because the selected Java was not usable.');
      }
      const requiredMajor = await this.majorForVersion(server.mcVersion);
      const compat = evaluateJavaCompatibility(server.mcVersion, runtime.major, requiredMajor);
      if (!compat.compatible) {
        throw new NomaError('JAVA_INCOMPATIBLE', compat.message, {
          hint: `Required: Java ${compat.requiredMajor}. Selected: ${server.javaPath}. Select a compatible Java.`,
        });
      }
    }

    state.snapshot.status = 'installing';
    state.snapshot.installing = true;
    state.snapshot.installMessage = 'Preparing installation...';
    state.snapshot.lastError = null;
    this.emitStatus(serverId);
    this.logger.info('install', `Installing ${server.type} ${server.mcVersion} for ${serverId}`);

    const run = async (): Promise<ServerRecord> => {
      try {
        const result = await installServerSoftware({
          dir: server.dir,
          type: server.type,
          mcVersion: server.mcVersion,
          javaPath: runtime ? runtime.path : server.javaPath,
          loaderVersion: server.loaderVersion,
          build: server.build,
          ctx: this.providerContext,
          onProgress: (p: InstallProgress) => {
            state.snapshot.installMessage = p.message;
            this.emitEvent({ type: 'server:install', data: { serverId, ...p } });
            this.emitStatus(serverId);
          },
          onLog: (line) => {
            this.logger.debug('install', `[${serverId}] ${line}`);
          },
        });

        // EULA: never accepted silently. Not used by Bedrock Dedicated Server.
        let eulaAccepted = server.eulaAccepted;
        if (server.type !== 'bedrock') {
          const eulaPath = path.join(server.dir, 'eula.txt');
          const eulaExisting = await fs.readFile(eulaPath, 'utf8').catch(() => null);
          if (eulaExisting !== null) {
            eulaAccepted = isEulaAcceptedText(eulaExisting);
            if (eulaAccepted && !server.eulaAccepted) await fs.writeFile(eulaPath, ensureEulaText(true), 'utf8');
          } else {
            await fs.writeFile(eulaPath, ensureEulaText(server.eulaAccepted), 'utf8');
          }
        }

        const propsPath = path.join(server.dir, 'server.properties');
        const propsExisting = await fs.readFile(propsPath, 'utf8').catch(() => null);
        if (propsExisting === null) {
          if (server.type === 'bedrock') {
            // Bedrock uses the same file name but a much smaller key set. Only the port is set.
            await fs.writeFile(propsPath, `server-name=${server.name}\nserver-port=${server.port}\nlevel-name=Bedrock level\n`, 'utf8');
          } else {
            await fs.writeFile(propsPath, initialProperties(server.port, server.name), 'utf8');
          }
        }

        const updated =         this.store.updateServer(serverId, {
          installed: true,
          loaderVersion: result.meta.loaderVersion,
          build: result.meta.build,
          javaMajor: runtime ? (result.resolved.javaMajor ?? runtime.major) : server.javaMajor,
          eulaAccepted: server.type === 'bedrock' ? true : eulaAccepted,
          updatedAt: new Date().toISOString(),
        });
        state.snapshot.status = 'stopped';
        state.snapshot.installing = false;
        state.snapshot.installMessage = null;
        this.emitStatus(serverId);
        this.emitEvent({ type: 'servers', data: { reason: 'installed' } });
        this.activity('server_installed', `${SERVER_TYPE_LABELS[server.type]} ${server.mcVersion} installed for "${server.name}"`, serverId);
        this.logger.info('install', `Installed ${server.type} ${server.mcVersion} for ${serverId}`);
        await Promise.all([this.refreshMods(serverId).catch(() => undefined), this.refreshPlugins(serverId).catch(() => undefined)]);
        this.scheduler.refreshServerJobs(serverId);
        return updated;
      } catch (e) {
        const nerr = e instanceof NomaError ? e : new NomaError('INSTALL_FAILED', `The server could not be installed: ${errorMessage(e)}`);
        state.snapshot.status = 'install_failed';
        state.snapshot.installing = false;
        state.snapshot.installMessage = null;
        state.snapshot.lastError = nerr.message + (nerr.hint ? ` ${nerr.hint}` : '');
        this.emitStatus(serverId);
        this.emitEvent({ type: 'servers', data: { reason: 'install_failed' } });
        this.activity('install_failed', `Installation failed: ${nerr.message}`, serverId);
        this.logger.error('install', `Installation failed for ${serverId}: ${nerr.message}`, { details: nerr.details, hint: nerr.hint });
        throw nerr;
      }
    };

    const promise = run();
    state.installPromise = promise.then(() => undefined, () => undefined).finally(() => {
      state.installPromise = null;
    });
    return promise;
  }

  deleteServer(serverId: string, opts: { deleteFiles?: boolean; confirm?: boolean }): { deleted: boolean; filesDeleted: boolean } {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    if (opts.confirm !== true) throw err.invalid('Deleting a server needs confirmation.');
    if (state.process) throw new NomaError('SERVER_ALREADY_RUNNING', 'Stop the server before deleting it.');
    if (state.snapshot.installing) throw new NomaError('CONFLICT', 'The server is being installed. Wait for the installation to finish.');
    this.clearRuntimeTimers(state);
    const dir = path.resolve(server.dir);
    const deleteFiles = opts.deleteFiles === true;
    if (deleteFiles) {
      const root = path.parse(dir).root;
      const home = path.resolve(os.homedir());
      if (dir === root || dir === home || dir === path.resolve(this.paths.dataDir) || isPathInside(dir, this.paths.dataDir)) {
        throw err.invalid('That folder cannot be deleted automatically.', 'Delete the files manually if you really want them removed.');
      }
    }
    void this.externalAccess.onServerDeleted(serverId).catch((e) => this.logger.warn('external', `Could not clean up external access: ${errorMessage(e)}`));
    this.runtimes.delete(serverId);
    this.store.deleteServer(serverId);
    this.updates.invalidate(serverId);
    this.emitEvent({ type: 'servers', data: { reason: 'deleted' } });
    this.emitEvent({ type: 'schedules', data: { serverId } });
    this.activity('server_deleted', `Server "${server.name}" removed${deleteFiles ? ' (files deleted)' : ''}`);
    this.logger.info('servers', `Deleted server ${serverId}`, { deleteFiles });
    if (deleteFiles) {
      void fs.rm(dir, { recursive: true, force: false, maxRetries: 3, retryDelay: 200 }).catch((e) => {
        this.logger.warn('servers', `Could not delete files in ${dir}: ${errorMessage(e)}`);
        this.activity('delete_files_failed', `Some files of "${server.name}" could not be deleted: ${errorMessage(e)}`);
      });
    }
    // Stop scheduled jobs for the removed server.
    setTimeout(() => this.scheduler.refreshServerJobs(serverId), 0);
    return { deleted: true, filesDeleted: deleteFiles };
  }

  // ------------------------------------------------------------------ server settings

  async updateServer(serverId: string, patch: ServerUpdateInput): Promise<ServerRecord> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    const changes: Partial<ServerRecord> = {};
    if (patch.name !== undefined) changes.name = validateServerName(patch.name);
    if (patch.memoryMb !== undefined) changes.memoryMb = validateMemoryMb(patch.memoryMb, safeMaxMemoryMb());
    if (patch.jvmArgs !== undefined) changes.jvmArgs = validateJvmArgs(patch.jvmArgs);
    if (patch.startupArgs !== undefined) changes.startupArgs = validateStartupArgs(patch.startupArgs);
    if (patch.env !== undefined) changes.env = validateEnv(patch.env);
    if (patch.autoRestart !== undefined) changes.autoRestart = Boolean(patch.autoRestart);
    if (patch.shutdownTimeoutSeconds !== undefined) changes.shutdownTimeoutSeconds = validateShutdownTimeout(patch.shutdownTimeoutSeconds);
    if (patch.restartEveryHours !== undefined) changes.restartEveryHours = validateRestartEveryHours(patch.restartEveryHours);
    if (patch.maxRestarts !== undefined || patch.restartWindowMinutes !== undefined || patch.restartDelaySeconds !== undefined) {
      const crash = validateCrashRestartSettings(
        patch.maxRestarts ?? server.maxRestarts,
        patch.restartWindowMinutes ?? server.restartWindowMinutes,
        patch.restartDelaySeconds ?? server.restartDelaySeconds,
      );
      changes.maxRestarts = crash.maxRestarts;
      changes.restartWindowMinutes = crash.restartWindowMinutes;
      changes.restartDelaySeconds = crash.restartDelaySeconds;
    }
    if (patch.autoBackup !== undefined) {
      const auto = validateAutoBackup(patch.autoBackup);
      auto.directory = await this.validateCustomBackupDirectory(auto.directory, server.dir);
      changes.autoBackup = auto;
    }
    if (patch.profileId !== undefined) {
      if (patch.profileId !== null) {
        if (!this.store.getProfile(String(patch.profileId))) throw err.notFound('Profile');
      }
      changes.profileId = patch.profileId;
    }
    if (patch.javaPath !== undefined) {
      let rt: JavaRuntime;
      try {
        rt = await inspectJava(patch.javaPath);
      } catch (e) {
        throw toJavaStartError(e, String(patch.javaPath), 'The selected Java installation could not be used.');
      }
      const requiredMajor = await this.majorForVersion(server.mcVersion);
      const compat = evaluateJavaCompatibility(server.mcVersion, rt.major, requiredMajor);
      if (!compat.compatible) {
        throw new NomaError('JAVA_INCOMPATIBLE', compat.message, {
          hint: `This server requires Java ${compat.requiredMajor}. You selected Java ${rt.major}.`,
        });
      }
      changes.javaPath = rt.path;
      changes.javaMajor = rt.major;
    }
    if (patch.port !== undefined) {
      const port = validatePort(patch.port);
      if (port !== server.port) {
        if (state.process) {
          throw new NomaError('CONFLICT', 'Stop the server before changing its port.', { hint: 'Change the port while the server is stopped, then start it again.' });
        }
        const check = await checkPortFree(port, server.type === 'bedrock' ? 'udp' : 'tcp');
        if (!check.free) throw new NomaError('PORT_IN_USE', check.message);
        changes.port = port;
      }
    }
    if (patch.eulaAccepted !== undefined) {
      await this.writeEulaFile(server.dir, Boolean(patch.eulaAccepted));
      changes.eulaAccepted = Boolean(patch.eulaAccepted);
    }
    if (Object.keys(changes).length === 0) return server;
    changes.updatedAt = new Date().toISOString();
    const updated = this.store.updateServer(serverId, changes);

    // Keep server.properties in sync with the port chosen in the UI (if the file exists).
    if (changes.port !== undefined) {
      const propsPath = path.join(server.dir, 'server.properties');
      const text = await fs.readFile(propsPath, 'utf8').catch(() => null);
      const newText = setPropertiesText(text ?? '#Minecraft server properties\n', { 'server-port': String(changes.port) });
      await fs.writeFile(propsPath, newText, 'utf8').catch(() => undefined);
    }
    if (changes.autoBackup !== undefined || changes.restartEveryHours !== undefined) {
      this.scheduler.refreshServerJobs(serverId);
    }
    this.emitEvent({ type: 'servers', data: { reason: 'updated' } });
    this.emitStatus(serverId);
    this.logger.info('servers', `Updated settings for ${serverId}`, { fields: Object.keys(changes) });
    return updated;
  }

  private async writeEulaFile(serverDir: string, accepted: boolean): Promise<void> {
    const eulaPath = path.join(serverDir, 'eula.txt');
    await fs.mkdir(serverDir, { recursive: true });
    await fs.writeFile(eulaPath, ensureEulaText(accepted), 'utf8');
  }

  async setEula(serverId: string, accepted: boolean): Promise<ServerRecord> {
    const server = this.getServer(serverId);
    await this.writeEulaFile(server.dir, accepted);
    const updated = this.store.updateServer(serverId, { eulaAccepted: accepted, updatedAt: new Date().toISOString() });
    this.activity('eula', accepted ? `Minecraft EULA accepted for "${server.name}"` : `Minecraft EULA declined for "${server.name}"`, serverId);
    this.emitEvent({ type: 'servers', data: { reason: 'updated' } });
    return updated;
  }

  // ------------------------------------------------------------------ profiles

  private validateProfileInput(input: ProfileInput, partial = false): {
    name: string;
    description: string;
    javaPath: string | null;
    javaMajor: number | null;
    memoryMb: number | null;
    jvmArgs: string[] | null;
    startupArgs: string[] | null;
    env: Record<string, string> | null;
  } {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 60) throw err.invalid('Give the profile a name (maximum 60 characters).');
    const description = typeof input?.description === 'string' ? input.description.trim().slice(0, 300) : '';
    let javaPath: string | null = null;
    let javaMajor: number | null = null;
    if (input.javaPath !== undefined && input.javaPath !== null && input.javaPath !== '') {
      if (typeof input.javaPath !== 'string' || input.javaPath.includes('\0') || !path.isAbsolute(input.javaPath)) {
        throw err.invalid('The Java path in a profile must be a full path to a java executable.');
      }
      javaPath = path.resolve(input.javaPath);
      javaMajor = typeof input.javaMajor === 'number' && Number.isInteger(input.javaMajor) ? input.javaMajor : null;
    }
    const memoryMb = input.memoryMb === undefined || input.memoryMb === null ? null : validateMemoryMb(input.memoryMb, safeMaxMemoryMb());
    const jvmArgs = input.jvmArgs === undefined || input.jvmArgs === null ? null : validateJvmArgs(input.jvmArgs);
    const startupArgs = input.startupArgs === undefined || input.startupArgs === null ? null : validateStartupArgs(input.startupArgs);
    const env = input.env === undefined || input.env === null ? null : validateEnv(input.env);
    void partial;
    return { name, description, javaPath, javaMajor, memoryMb, jvmArgs, startupArgs, env };
  }

  listProfiles(): ServerProfile[] {
    return this.store.listProfiles();
  }

  getProfile(profileId: string): ServerProfile {
    const profile = this.store.getProfile(profileId);
    if (!profile) throw err.notFound('Profile');
    return profile;
  }

  createProfile(input: ProfileInput): ServerProfile {
    const clean = this.validateProfileInput(input);
    const now = new Date().toISOString();
    const profile: ServerProfile = { id: generateId('prf_'), ...clean, createdAt: now, updatedAt: now };
    this.store.insertProfile(profile);
    this.activity('profile_created', `Profile "${profile.name}" created`);
    return profile;
  }

  updateProfile(profileId: string, input: Partial<ProfileInput>): ServerProfile {
    const existing = this.getProfile(profileId);
    const merged: ProfileInput = {
      name: input.name ?? existing.name,
      description: input.description ?? existing.description,
      javaPath: input.javaPath !== undefined ? input.javaPath : existing.javaPath,
      javaMajor: input.javaMajor !== undefined ? input.javaMajor : existing.javaMajor,
      memoryMb: input.memoryMb !== undefined ? input.memoryMb : existing.memoryMb,
      jvmArgs: input.jvmArgs !== undefined ? input.jvmArgs : existing.jvmArgs,
      startupArgs: input.startupArgs !== undefined ? input.startupArgs : existing.startupArgs,
      env: input.env !== undefined ? input.env : existing.env,
    };
    const clean = this.validateProfileInput(merged);
    const updated: ServerProfile = { ...existing, ...clean, updatedAt: new Date().toISOString() };
    this.store.updateProfile(updated);
    this.activity('profile_updated', `Profile "${updated.name}" updated`);
    return updated;
  }

  duplicateProfile(profileId: string): ServerProfile {
    const existing = this.getProfile(profileId);
    const now = new Date().toISOString();
    const copy: ServerProfile = {
      ...existing,
      id: generateId('prf_'),
      name: `${existing.name} (copy)`.slice(0, 60),
      createdAt: now,
      updatedAt: now,
    };
    this.store.insertProfile(copy);
    this.activity('profile_duplicated', `Profile "${existing.name}" duplicated`);
    return copy;
  }

  deleteProfile(profileId: string): void {
    const existing = this.getProfile(profileId);
    this.store.deleteProfile(profileId);
    for (const server of this.store.listServers()) {
      if (server.profileId === profileId) this.store.updateServer(server.id, { profileId: null });
    }
    this.activity('profile_deleted', `Profile "${existing.name}" deleted`);
    this.emitEvent({ type: 'servers', data: { reason: 'profiles' } });
  }

  async applyProfile(serverId: string, profileId: string): Promise<ServerRecord> {
    const profile = this.getProfile(profileId);
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    const patch: ServerUpdateInput = { profileId: profile.id };
    // Validate memory and Java against this specific server before applying anything.
    if (profile.memoryMb !== null) patch.memoryMb = profile.memoryMb;
    if (profile.jvmArgs !== null) patch.jvmArgs = profile.jvmArgs;
    if (profile.startupArgs !== null) patch.startupArgs = profile.startupArgs;
    if (profile.env !== null) patch.env = profile.env;
    if (profile.javaPath) {
      let rt: JavaRuntime;
      try {
        rt = await inspectJava(profile.javaPath);
      } catch (e) {
        throw toJavaStartError(e, profile.javaPath, `Profile "${profile.name}" uses a Java installation that is not available.`);
      }
      const requiredMajor = await this.majorForVersion(server.mcVersion);
      const compat = evaluateJavaCompatibility(server.mcVersion, rt.major, requiredMajor);
      if (!compat.compatible) {
        throw new NomaError('JAVA_INCOMPATIBLE', `Profile "${profile.name}" cannot be applied: ${compat.message}`, {
          hint: `This server needs Java ${compat.requiredMajor}; the profile uses Java ${rt.major}.`,
        });
      }
      patch.javaPath = rt.path;
    }
    void state;
    return this.updateServer(serverId, patch);
  }

  // ------------------------------------------------------------------ import

  async inspectImport(inputPath: string): Promise<ImportDetection> {
    if (typeof inputPath !== 'string' || inputPath.trim() === '' || inputPath.includes('\0')) {
      throw err.invalid('Choose a server folder or server jar file.');
    }
    const detection = await detectServer(inputPath);
    return detection;
  }

  async importServer(input: ImportInput): Promise<ServerRecord> {
    if (!input || typeof input.path !== 'string' || input.path.trim() === '' || input.path.includes('\0')) {
      throw err.invalid('Choose a server folder or server jar file.');
    }
    const detection = await detectServer(input.path);
    if (!detection.type || !detection.mcVersion) {
      throw new NomaError('IMPORT_FAILED', 'The server software or Minecraft version could not be detected.', {
        hint: 'The folder must contain a server jar (Vanilla, Paper, Purpur, Fabric) or Forge/NeoForge libraries.',
      });
    }
    if (!SERVER_TYPE_LABELS[detection.type]) throw new NomaError('IMPORT_FAILED', 'The detected server software is not supported.');
    const name = input.name !== undefined && input.name !== '' ? validateServerName(input.name) : validateServerName(path.basename(detection.dir));
    let dir = detection.dir;
    const sourcePath = path.resolve(input.path);

    if (input.copyTo) {
      if (typeof input.copyTo !== 'string' || !path.isAbsolute(input.copyTo) || input.copyTo.includes('\0')) {
        throw err.invalid('The copy destination must be a full folder path.');
      }
      const copyTo = path.resolve(input.copyTo);
      if (isPathInside(detection.dir, copyTo)) throw err.invalid('The copy destination cannot be inside the server folder.');
      const existing = await fs.stat(copyTo).catch(() => null);
      if (existing) {
        const entries = existing.isDirectory() ? await fs.readdir(copyTo) : ['file'];
        if (entries.length > 0) throw new NomaError('CONFLICT', `The folder "${copyTo}" is not empty.`);
      }
      for (const s of this.store.listServers()) {
        if (isPathInside(s.dir, copyTo) || isPathInside(copyTo, s.dir)) throw new NomaError('CONFLICT', `The folder overlaps with the server "${s.name}".`);
      }
      try {
        await fs.mkdir(path.dirname(copyTo), { recursive: true });
        await fs.cp(detection.dir, copyTo, { recursive: true, errorOnExist: false });
      } catch (e) {
        throw new NomaError('IMPORT_FAILED', 'The server folder could not be copied.', { hint: `Destination: ${copyTo}`, details: errorMessage(e) });
      }
      dir = copyTo;
    }

    const requiredMajor = detection.javaMajorRequired ?? requiredJavaMajorFor(detection.mcVersion!);
    let javaRuntime: JavaRuntime | null = null;
    if (input.javaPath) {
      try {
        javaRuntime = await inspectJava(input.javaPath);
      } catch (e) {
        throw toJavaStartError(e, String(input.javaPath), 'The selected Java installation could not be used.');
      }
    } else {
      const runtimes = await this.detectJava();
      javaRuntime = pickRuntimeFor(runtimes, requiredMajor);
      if (!javaRuntime) {
        throw new NomaError('JAVA_NOT_FOUND', `This server needs Java ${requiredMajor}, but no compatible Java was found on this computer.`, {
          hint: `Install Java ${requiredMajor} or download it in Settings → Java, then import the server again.`,
        });
      }
    }
    const compat = evaluateJavaCompatibility(detection.mcVersion!, javaRuntime.major, requiredMajor);
    if (!compat.compatible) {
      throw new NomaError('JAVA_INCOMPATIBLE', compat.message, {
        hint: `This server requires Java ${compat.requiredMajor}. You selected Java ${javaRuntime.major} (${javaRuntime.path}).`,
      });
    }

    // Detect the launch layout and write Noma metadata (does not change game files).
    let meta: NomaMeta;
    if (detection.type === 'forge' || detection.type === 'neoforge') {
      if (!detection.loaderVersion) {
        throw new NomaError('IMPORT_FAILED', 'The Forge/NeoForge loader version could not be detected.', {
          hint: 'Install the server software again, or choose a server folder with a completed Forge/NeoForge installation.',
        });
      }
      const argsFile = await findArgsFile(dir, detection.type, detection.mcVersion!, detection.loaderVersion);
      if (!argsFile) {
        throw new NomaError('IMPORT_FAILED', 'The Forge/NeoForge launch files were not found in the server folder.', {
          hint: 'Run the Forge/NeoForge installer once in that folder, or import with the Forge/NeoForge installer layout.',
        });
      }
      meta = {
        schema: 1 as const,
        type: detection.type,
        mcVersion: detection.mcVersion,
        loaderVersion: detection.loaderVersion,
        build: null,
        installMethod: 'installer' as const,
        jarFile: null,
        argsFile,
        installedAt: new Date().toISOString(),
      };
    } else {
      let jarFile = detection.jarFile ?? 'server.jar';
      let jarExists = await fs.stat(path.join(dir, jarFile)).then((s) => s.isFile(), () => false);
      if (!jarExists) {
        // Fall back to a jar named like the detected software in the folder root.
        const entries = await fs.readdir(dir).catch(() => [] as string[]);
        const fallback = entries.find((f) => /\.jar$/i.test(f) && /server|paper|purpur|fabric|vanilla/i.test(f));
        if (fallback) {
          jarFile = fallback;
          jarExists = true;
        }
      }
      if (!jarExists) {
        throw new NomaError('IMPORT_FAILED', 'No runnable server jar was found in the server folder.', {
          hint: 'Select the server.jar file or a folder that contains it.',
        });
      }
      meta = {
        schema: 1 as const,
        type: detection.type,
        mcVersion: detection.mcVersion,
        loaderVersion: detection.loaderVersion,
        build: null,
        installMethod: 'jar' as const,
        jarFile,
        argsFile: null,
        installedAt: new Date().toISOString(),
      };
    }
    await fs.mkdir(path.join(dir, '.noma'), { recursive: true });
    await fs.writeFile(path.join(dir, '.noma', 'server.json'), JSON.stringify(meta, null, 2), 'utf8');

    const eulaPath = path.join(dir, 'eula.txt');
    if (!(await fs.stat(eulaPath).then(() => true, () => false))) {
      await fs.writeFile(eulaPath, ensureEulaText(false), 'utf8');
    }
    const eulaAccepted = await fs.readFile(eulaPath, 'utf8').then(isEulaAcceptedText, () => false);

    const availableMemory = safeMaxMemoryMb();
    const memoryMb = input.memoryMb !== undefined ? validateMemoryMb(input.memoryMb, availableMemory) : validateMemoryMb(Math.min(2048, availableMemory), availableMemory);
    const now = new Date().toISOString();
    const record: ServerRecord = {
      id: generateId('srv_'),
      name,
      type: detection.type,
      mcVersion: detection.mcVersion,
      loaderVersion: detection.loaderVersion,
      build: null,
      dir,
      javaPath: javaRuntime.path,
      javaMajor: javaRuntime.major,
      memoryMb,
      jvmArgs: [],
      startupArgs: [],
      env: {},
      port: validatePort(detection.port),
      eulaAccepted,
      autoRestart: true,
      maxRestarts: 3,
      restartWindowMinutes: 10,
      restartDelaySeconds: 10,
      restartEveryHours: 0,
      shutdownTimeoutSeconds: 30,
      autoBackup: { enabled: false, everyHours: 24, maxBackups: 10, directory: null },
      profileId: null,
      installed: true,
      createdAt: now,
      updatedAt: now,
      lastStartedAt: null,
      lastExitCode: null,
      lastExitAt: null,
      crashCount: 0,
      restartCount: 0,
      importSource: sourcePath,
    };
    this.store.insertServer(record);
    this.runtimes.set(record.id, newRuntime(record.id));
    this.activity('server_imported', `Imported "${record.name}" (${SERVER_TYPE_LABELS[record.type]} ${record.mcVersion}) from ${sourcePath}`, record.id);
    this.logger.info('import', `Imported server ${record.id} from ${sourcePath}`, { dir, type: record.type, mcVersion: record.mcVersion });
    this.emitEvent({ type: 'servers', data: { reason: 'imported' } });
    await Promise.all([
      this.refreshMods(record.id).catch(() => undefined),
      this.refreshPlugins(record.id).catch(() => undefined),
      this.refreshPlayers(record.id).catch(() => undefined),
    ]);
    this.scheduler.refreshServerJobs(record.id);
    return record;
  }

  // ------------------------------------------------------------------ lifecycle

  async startServer(serverId: string): Promise<RuntimeSnapshot> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    if (this.closed) throw new NomaError('SHUTTING_DOWN', 'The server manager is shutting down.');
    if (state.process && ['starting', 'online', 'stopping'].includes(state.snapshot.status)) {
      throw new NomaError('SERVER_ALREADY_RUNNING', 'The server is already running.');
    }
    if (state.snapshot.status === 'installing' || state.installPromise) {
      throw new NomaError('CONFLICT', 'Wait until the installation has finished.');
    }
    if (state.restartTimer) {
      clearTimeout(state.restartTimer);
      state.restartTimer = null;
      state.snapshot.restartAt = null;
      state.snapshot.restartReason = null;
    }
    if (!server.installed) {
      throw new NomaError('NOT_INSTALLED', 'The server software is not installed yet.', { hint: 'Install the server software first.' });
    }

    // The Java Edition EULA does not apply to Bedrock Dedicated Server.
    if (server.type !== 'bedrock') {
      const eulaText = await fs.readFile(path.join(server.dir, 'eula.txt'), 'utf8').catch(() => null);
      const eulaAccepted = eulaText !== null && isEulaAcceptedText(eulaText);
      if (!eulaAccepted) {
        if (server.eulaAccepted) this.store.updateServer(serverId, { eulaAccepted: false });
        throw new NomaError('EULA_NOT_ACCEPTED', 'The Minecraft EULA has not been accepted for this server.', {
          hint: 'The Minecraft EULA (https://aka.ms/MinecraftEULA) must be accepted before the server can start. Accept it in the server settings.',
        });
      }
      if (!server.eulaAccepted) this.store.updateServer(serverId, { eulaAccepted: true });
    }

    const meta = await readMeta(server.dir);
    if (!meta) {
      throw new NomaError('SERVER_FILES_INVALID', 'The server launch files are missing.', {
        hint: `Expected ${path.join(server.dir, '.noma', 'server.json')}. Reinstall the server software.`,
      });
    }
    if (server.type === 'bedrock') {
      const binary = path.join(server.dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server');
      const binaryOk = await fs.stat(binary).then((s) => s.isFile(), () => false);
      if (!binaryOk) {
        throw new NomaError('SERVER_FILES_INVALID', 'The Bedrock server executable is missing.', {
          hint: `Expected ${binary}. Reinstall the Bedrock server software.`,
        });
      }
    } else if (meta.installMethod === 'jar') {
      const jarOk = meta.jarFile ? await fs.stat(path.join(server.dir, meta.jarFile)).then((s) => s.isFile(), () => false) : false;
      if (!jarOk) {
        throw new NomaError('SERVER_FILES_INVALID', 'The server jar file is missing.', {
          hint: `Expected ${path.join(server.dir, meta.jarFile ?? 'server.jar')}. Reinstall the server software.`,
        });
      }
    } else {
      const argsOk = meta.argsFile ? await fs.stat(path.join(server.dir, meta.argsFile)).then((s) => s.isFile(), () => false) : false;
      if (!argsOk) {
        throw new NomaError('SERVER_FILES_INVALID', 'The forge/neoforge launch file is missing.', {
          hint: 'Reinstall the server software to repair the installation.',
        });
      }
    }

    // Validate Java and compatibility before spawning anything (Java Edition only).
    let javaRuntime: JavaRuntime | null = null;
    if (server.type !== 'bedrock') {
      try {
        javaRuntime = await inspectJava(server.javaPath);
      } catch (e) {
        throw toJavaStartError(e, server.javaPath, 'Minecraft server could not start because the selected Java executable was not found or is not usable.');
      }
      const requiredMajor = await this.majorForVersion(server.mcVersion);
      const compat = evaluateJavaCompatibility(server.mcVersion, javaRuntime.major, requiredMajor);
      if (!compat.compatible) {
        throw new NomaError('JAVA_INCOMPATIBLE', `Minecraft server could not start. ${compat.message}`, {
          hint: `This server requires Java ${compat.requiredMajor}. You currently selected Java ${javaRuntime.major} (${server.javaPath}). Select a compatible Java.`,
        });
      }
    }

    // Port check
    const portCheck = await checkPortFree(server.port, server.type === 'bedrock' ? 'udp' : 'tcp');
    if (!portCheck.free) {
      throw new NomaError('PORT_IN_USE', `Minecraft server could not start. ${portCheck.message}`, {
        hint: `Port ${server.port} is used by another program. Close it or change the server port.`,
      });
    }

    let launch: { args: string[] } = { args: [] };
    if (server.type !== 'bedrock') {
      try {
        const jvmArgs = validateJvmArgs(server.jvmArgs);
        const startupArgs = validateStartupArgs(server.startupArgs);
        launch = buildLaunchCommand(meta, { jvmArgs, startupArgs, memoryMb: server.memoryMb });
      } catch (e) {
        if (e instanceof NomaError) throw e;
        throw new NomaError('SERVER_FILES_INVALID', 'The server launch arguments are not valid.', { details: errorMessage(e) });
      }
    }

    // Reset runtime state for the new run.
    if (state.stopTimer) clearTimeout(state.stopTimer);
    state.stopTimer = null;
    state.stopRequested = false;
    state.wasReady = false;
    state.cpuPercent = null;
    state.ramMb = null;
    state.snapshot.status = 'starting';
    state.snapshot.ready = false;
    state.snapshot.startedAt = new Date().toISOString();
    state.snapshot.stoppedAt = null;
    state.snapshot.ready = false;
    state.snapshot.playersOnline = [];
    state.snapshot.playersMax = null;
    try {
      const propsText = await fs.readFile(path.join(server.dir, 'server.properties'), 'utf8');
      const maxPlayers = Number(parsePropertiesText(propsText).values['max-players']);
      if (Number.isInteger(maxPlayers) && maxPlayers > 0) state.snapshot.playersMax = maxPlayers;
    } catch {
      // server.properties is optional here; the list command will report the real value.
    }
    state.snapshot.tps = null;
    state.snapshot.cpuPercent = null;
    state.snapshot.ramMb = null;
    state.snapshot.uptimeSeconds = 0;
    state.snapshot.restartAt = null;
    state.snapshot.restartReason = null;
    state.snapshot.lastError = null;
    state.snapshot.crash = null;
    state.stoppingPromise = null;

    if (server.type === 'bedrock') {
      this.logger.info('server', `Starting ${server.id} (Bedrock ${server.mcVersion})`, { port: server.port });
      this.activity('server_starting', `Starting "${server.name}"`, serverId);
      this.appendSystemLine(serverId, `Starting ${SERVER_TYPE_LABELS[server.type]} ${server.mcVersion} on UDP ${server.port}...`);
    } else {
      this.logger.info('server', `Starting ${server.id} (${server.type} ${server.mcVersion}) with Java ${javaRuntime!.major}`, {
        memoryMb: server.memoryMb,
      });
      this.activity('server_starting', `Starting "${server.name}"`, serverId);
      this.appendSystemLine(serverId, `Starting ${SERVER_TYPE_LABELS[server.type]} ${server.mcVersion} with Java ${javaRuntime!.major} (${server.memoryMb} MB)...`);
    }

    let child: ChildProcess;
    try {
      if (server.type === 'bedrock') {
        const binary = path.join(server.dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server');
        child = spawnJavaServer({
          javaPath: binary,
          args: [],
          cwd: server.dir,
          env: server.env,
          onStdout: (line) => this.handleOutput(serverId, line, 'stdout'),
          onStderr: (line) => this.handleOutput(serverId, line, 'stderr'),
          onExit: (info) => this.handleExit(serverId, info.code, info.signal, info.error),
        });
      } else {
        child = spawnJavaServer({
          javaPath: javaRuntime!.path,
          args: launch.args,
          cwd: server.dir,
          env: server.env,
          onStdout: (line) => this.handleOutput(serverId, line, 'stdout'),
          onStderr: (line) => this.handleOutput(serverId, line, 'stderr'),
          onExit: (info) => this.handleExit(serverId, info.code, info.signal, info.error),
        });
      }
    } catch (e) {
      state.snapshot.status = 'stopped';
      state.snapshot.lastError = errorMessage(e);
      this.emitStatus(serverId);
      throw new NomaError('PROCESS_START_FAILED', 'Minecraft server could not start.', { hint: server.type === 'bedrock' ? `Bedrock binary: ${path.join(server.dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server')}` : `Selected Java: ${javaRuntime!.path}`, details: errorMessage(e) });
    }
    state.process = child;
    state.snapshot.pid = child.pid ?? null;
    this.store.updateServer(serverId, {
      lastStartedAt: state.snapshot.startedAt,
      javaMajor: server.type === 'bedrock' ? server.javaMajor : javaRuntime!.major,
      updatedAt: new Date().toISOString(),
    });
    this.emitStatus(serverId);
    if (child.pid) this.startMonitoring(serverId, child.pid);
    return cloneSnapshot(state.snapshot);
  }

  private startMonitoring(serverId: string, pid: number): void {
    const state = this.runtimes.get(serverId);
    if (!state) return;
    state.sampler?.stop();
    state.sampler = new ProcessMetricsSampler(pid, {
      intervalMs: 5000,
      onSample: (sample) => {
        state.cpuPercent = sample.cpuPercent;
        state.ramMb = sample.ramMb;
        state.snapshot.cpuPercent = sample.cpuPercent;
        state.snapshot.ramMb = sample.ramMb;
        this.emitStatus(serverId);
      },
      onError: (msg) => this.logger.debug('metrics', msg),
    });
    state.sampler.start();
    if (state.metricsTimer) clearInterval(state.metricsTimer);
    state.metricsTimer = setInterval(() => {
      void this.recordMetricSample(serverId);
    }, 10_000);
    state.metricsTimer.unref?.();
  }

  private async recordMetricSample(serverId: string): Promise<void> {
    const state = this.runtimes.get(serverId);
    const server = this.store.getServer(serverId);
    if (!state || !server) return;
    if (!['starting', 'online'].includes(state.snapshot.status)) return;
    const now = Date.now();
    if (now - state.diskCheckedAt > 60_000) {
      state.diskCheckedAt = now;
      try {
        state.diskBytes = await getDirectorySize(server.dir);
        const space = await getDiskSpace(server.dir);
        state.diskFreeBytes = space.freeBytes;
        const settings = this.store.getSettings();
        if (space.freeBytes !== null && space.freeBytes / 1024 / 1024 < settings.diskLowThresholdMb && now - state.lastDiskWarningAt > 6 * 3600_000) {
          state.lastDiskWarningAt = now;
          this.notify({
            type: 'disk_low',
            title: 'Disk space is low',
            body: `Only ${formatBytes(space.freeBytes)} free on the drive of "${server.name}".`,
            serverId,
            serverName: server.name,
          });
        }
      } catch {
        // ignore disk measurement failures
      }
    }
    const uptimeSec = state.snapshot.startedAt ? Math.floor((now - Date.parse(state.snapshot.startedAt)) / 1000) : null;
    state.snapshot.uptimeSeconds = uptimeSec;
    const sample: MetricSample = {
      ts: now,
      cpuPercent: state.cpuPercent,
      ramMb: state.ramMb,
      diskMb: state.diskBytes !== null ? Math.round(state.diskBytes / 1024 / 1024) : null,
      players: state.snapshot.playersOnline.length,
      tps: state.snapshot.tps,
      uptimeSec,
    };
    state.lastSample = sample;
    try {
      this.store.insertMetric(serverId, sample);
      state.metricWrites++;
      if (state.metricWrites % 25 === 0) this.store.trimMetricsPerServer(serverId, 20000);
    } catch (e) {
      this.logger.warn('metrics', `Could not store metric sample: ${errorMessage(e)}`);
    }
    this.emitStatus(serverId);
  }

  private startStatusPolling(serverId: string): void {
    const state = this.runtimes.get(serverId);
    if (!state) return;
    if (state.statusTimer) clearInterval(state.statusTimer);
    const server = this.store.getServer(serverId);
    if (!server) return;
    const poll = () => {
      if (!state.process || state.snapshot.status !== 'online') return;
      writeToProcess(state.process, 'list');
      if (isPluginType(server.type)) writeToProcess(state.process, 'tps');
    };
    state.statusTimer = setInterval(poll, 60_000);
    state.statusTimer.unref?.();
  }

  private handleOutput(serverId: string, rawLine: string, stream: 'stdout' | 'stderr'): void {
    const state = this.runtimes.get(serverId);
    if (!state) return;
    const parsed = parseConsoleLine(rawLine, stream);
    this.appendConsoleLine(serverId, rawLine, stream, parsed.level);

    if (parsed.ready) {
      const firstReady = !state.wasReady;
      state.wasReady = true;
      state.snapshot.ready = true;
      state.snapshot.tps = state.snapshot.tps ?? null;
      if (state.snapshot.status === 'starting') {
        state.snapshot.status = 'online';
        this.emitStatus(serverId);
        const server = this.store.getServer(serverId);
        if (firstReady && server) {
          this.logger.info('server', `Server ${serverId} is online`);
          this.activity('server_online', `"${server.name}" is online`, serverId);
          this.notify({
            type: 'started',
            title: `${server.name} is online`,
            body: `Minecraft ${server.mcVersion} · ${SERVER_TYPE_LABELS[server.type]} · port ${server.port}`,
            serverId,
            serverName: server.name,
          });
          this.startStatusPolling(serverId);
          void this.externalAccess.onServerOnline(serverId).catch((e) => this.logger.warn('external', `Automatic external access failed: ${errorMessage(e)}`));
          setTimeout(() => {
            if (state.process && state.snapshot.status === 'online') {
              writeToProcess(state.process, 'list');
              if (isPluginType(server.type)) writeToProcess(state.process, 'tps');
            }
          }, 1500).unref?.();
          void this.recordMetricSample(serverId).catch(() => undefined);
        }
      }
    }
    if (parsed.joined) {
      const name = parsed.joined;
      if (!state.snapshot.playersOnline.includes(name)) {
        state.snapshot.playersOnline = [...state.snapshot.playersOnline, name];
        this.emitStatus(serverId);
        this.schedulePlayerRefresh(serverId);
        const server = this.store.getServer(serverId);
        if (server) {
          this.activity('player_joined', `${name} joined "${server.name}"`, serverId);
          this.logger.info('players', `${name} joined ${serverId}`);
          this.notify({ type: 'player_join', title: `${name} joined`, body: `${server.name} · ${state.snapshot.playersOnline.length} online`, serverId, serverName: server.name });
        }
      }
    }
    if (parsed.left) {
      const name = parsed.left;
      if (state.snapshot.playersOnline.includes(name)) {
        state.snapshot.playersOnline = state.snapshot.playersOnline.filter((p) => p !== name);
        this.emitStatus(serverId);
        this.schedulePlayerRefresh(serverId);
        this.activity('player_left', `${name} left the server`, serverId);
      }
    }
    if (parsed.tps !== null) {
      state.snapshot.tps = parsed.tps;
      this.emitStatus(serverId);
    }
    if (parsed.list) {
      state.snapshot.playersOnline = parsed.list.players;
      if (parsed.list.max !== null) state.snapshot.playersMax = parsed.list.max;
      this.emitStatus(serverId);
      this.schedulePlayerRefresh(serverId);
    }
  }

  private schedulePlayerRefresh(serverId: string): void {
    const state = this.runtimes.get(serverId);
    if (!state) return;
    if (state.playerRefreshTimer) clearTimeout(state.playerRefreshTimer);
    state.playerRefreshTimer = setTimeout(() => {
      state.playerRefreshTimer = null;
      void this.refreshPlayers(serverId).catch(() => undefined);
    }, 1200);
    state.playerRefreshTimer.unref?.();
  }

  private appendSystemLine(serverId: string, text: string): void {
    this.appendConsoleLine(serverId, text, 'system', 'system');
  }

  private appendConsoleLine(serverId: string, raw: string, stream: ConsoleLine['stream'], level: ConsoleLine['level']): void {
    const state = this.runtimes.get(serverId);
    if (!state) return;
    const line: ConsoleLine = {
      seq: state.nextSeq++,
      ts: Date.now(),
      level,
      stream,
      text: raw.replace(/\r$/, ''),
      raw,
    };
    state.console.push(line);
    if (state.console.length > MAX_CONSOLE_LINES) state.console.splice(0, state.console.length - MAX_CONSOLE_LINES);
    state.snapshot.consoleSeq = line.seq;
    this.emitEvent({ type: 'server:console', data: { serverId, line } });
    for (const listener of state.consoleListeners) {
      try {
        listener(line);
      } catch {
        // ignore listener errors
      }
    }
    void this.appendLogFile(serverId, line).catch(() => undefined);
  }

  private async appendLogFile(serverId: string, line: ConsoleLine): Promise<void> {
    const state = this.runtimes.get(serverId);
    const logPath = this.consoleLogPath(serverId);
    await fs.appendFile(logPath, `${formatLogFileLine(line.ts, line.raw)}\n`, 'utf8');
    if (state) {
      state.logLinesSinceRotateCheck++;
      if (state.logLinesSinceRotateCheck >= 300) {
        state.logLinesSinceRotateCheck = 0;
        const st = await fs.stat(logPath).catch(() => null);
        if (st && st.size > CONSOLE_LOG_ROTATE_BYTES) {
          await fs.rename(logPath, `${logPath}.1`).catch(() => undefined);
        }
      }
    }
  }

  private clearRuntimeTimers(state: RuntimeState): void {
    if (state.stopTimer) clearTimeout(state.stopTimer);
    if (state.restartTimer) clearTimeout(state.restartTimer);
    if (state.metricsTimer) clearInterval(state.metricsTimer);
    if (state.statusTimer) clearInterval(state.statusTimer);
    if (state.playerRefreshTimer) clearTimeout(state.playerRefreshTimer);
    state.stopTimer = null;
    state.restartTimer = null;
    state.metricsTimer = null;
    state.statusTimer = null;
    state.playerRefreshTimer = null;
    state.sampler?.stop();
    state.sampler = null;
  }

  private handleExit(serverId: string, code: number | null, signal: NodeJS.Signals | null, errorMsg?: string): void {
    const state = this.runtimes.get(serverId);
    if (!state) return;
    const server = this.store.getServer(serverId);
    const now = new Date();
    const wasRunning = state.process !== null || ['starting', 'online', 'stopping'].includes(state.snapshot.status);
    state.process = null;
    void this.externalAccess.onServerStopped(serverId).catch((e) => this.logger.warn('external', `Could not stop external access: ${errorMessage(e)}`));
    this.clearRuntimeTimers(state);
    state.snapshot.pid = null;
    state.snapshot.ready = false;
    state.snapshot.tps = null;
    state.snapshot.cpuPercent = null;
    state.snapshot.ramMb = null;
    state.snapshot.playersOnline = [];
    state.snapshot.stoppedAt = now.toISOString();
    state.snapshot.uptimeSeconds = state.snapshot.startedAt ? Math.floor((now.getTime() - Date.parse(state.snapshot.startedAt)) / 1000) : null;

    const resolveWaiters = () => {
      const waiters = state.exitWaiters.splice(0);
      for (const w of waiters) w();
    };

    // Spawn failure (for example Java could not be executed).
    if (errorMsg && code === null && !state.wasReady && !state.stopRequested) {
      state.snapshot.status = 'stopped';
      state.snapshot.lastError = `Minecraft server could not start. ${errorMsg}`;
      this.appendSystemLine(serverId, `Server could not start: ${errorMsg}`);
      this.logger.error('server', `Failed to spawn Java for ${serverId}: ${errorMsg}`);
      this.emitStatus(serverId);
      resolveWaiters();
      return;
    }

    if (state.stopRequested) {
      // Requested stop (graceful or forced).
      state.snapshot.status = 'stopped';
      state.snapshot.ready = false;
      state.stopRequested = false;
      const wasReady = state.wasReady;
      state.wasReady = false;
      if (server) {
        this.store.updateServer(serverId, { lastExitCode: code, lastExitAt: now.toISOString(), updatedAt: now.toISOString() });
        this.logger.info('server', `Server ${serverId} stopped (exit code ${code ?? 'none'})`);
        this.activity('server_stopped', `"${server.name}" stopped`, serverId);
        this.appendSystemLine(serverId, 'Server stopped.');
        if (wasReady) {
          this.notify({ type: 'stopped', title: `${server.name} stopped`, body: `Exit code: ${code ?? 'none'}`, serverId, serverName: server.name });
        }
      }
      this.emitStatus(serverId);
      this.emitEvent({ type: 'servers', data: { reason: 'stopped' } });
      resolveWaiters();
      return;
    }

    if (!wasRunning || !server) {
      // Nothing was running; make sure the state is clean.
      if (state.snapshot.status !== 'install_failed' && state.snapshot.status !== 'installing') state.snapshot.status = 'stopped';
      this.emitStatus(serverId);
      resolveWaiters();
      return;
    }

    // Unexpected exit -> crash handling.
    state.wasReady = false;
    state.snapshot.status = 'crashed';
    const tail = state.console.slice(-80).map((l) => l.text);
    const analysis = analyzeCrash(tail, code, server.type);
    let crashReportFile: string | null = null;
    try {
      const reportDir = path.join(server.dir, 'crash-reports');
      const files = fsSync.readdirSync(reportDir).filter((f) => f.endsWith('.txt'));
      let newest: { file: string; mtime: number } | null = null;
      for (const f of files) {
        try {
          const st = fsSync.statSync(path.join(reportDir, f));
          if (!newest || st.mtimeMs > newest.mtime) newest = { file: path.join(reportDir, f), mtime: st.mtimeMs };
        } catch {
          // ignore files that disappear
        }
      }
      const startedAt = state.snapshot.startedAt ? Date.parse(state.snapshot.startedAt) : 0;
      if (newest && newest.mtime >= startedAt - 5000) crashReportFile = newest.file;
    } catch {
      // No crash-reports folder.
    }
    const crashLogFile = path.join(this.paths.crashesDir, `${serverId}-${now.toISOString().replace(/[:.]/g, '-')}.log`);
    const crashInfo: CrashInfo = {
      at: now.toISOString(),
      exitCode: code,
      signal: signal ?? null,
      reason: analysis.reason,
      summary: analysis.summary,
      details: analysis.details,
      crashReportFile,
      logFile: crashLogFile,
      tail: tail.slice(-40),
    };
    void (async () => {
      try {
        await fs.mkdir(this.paths.crashesDir, { recursive: true });
        const text = [
          `Noma Server Manager crash record`,
          `Server: ${server.name} (${server.id}) - ${server.type} ${server.mcVersion}`,
          `Time: ${crashInfo.at}`,
          `Exit code: ${code ?? 'none'} Signal: ${signal ?? 'none'}`,
          `Reason: ${crashInfo.reason} - ${crashInfo.summary}`,
          ...crashInfo.details.map((d) => `Note: ${d}`),
          crashReportFile ? `Crash report: ${crashReportFile}` : 'Crash report: none found',
          '',
          '--- Last console lines ---',
          ...crashInfo.tail,
          '',
        ].join('\n');
        await fs.writeFile(crashLogFile, text, 'utf8');
      } catch {
        // ignore crash log write failures
      }
    })();
    state.snapshot.crash = crashInfo;
    state.snapshot.lastError = crashInfo.summary;
    const crashCount = server.crashCount + 1;
    this.store.updateServer(serverId, {
      lastExitCode: code,
      lastExitAt: now.toISOString(),
      crashCount,
      updatedAt: now.toISOString(),
    });
    this.appendSystemLine(serverId, `Server stopped unexpectedly: ${crashInfo.summary}`);
    this.logger.error('crash', `Server ${serverId} crashed: ${crashInfo.summary}`, { exitCode: code, signal, reason: crashInfo.reason });
    this.activity('server_crashed', `"${server.name}" crashed: ${crashInfo.summary}`, serverId, { exitCode: code, reason: crashInfo.reason });
    this.notify({
      type: 'crash',
      title: `${server.name} stopped unexpectedly`,
      body: `${crashInfo.summary}${crashInfo.details[0] ? ` ${crashInfo.details[0]}` : ''}`,
      serverId,
      serverName: server.name,
    });
    this.emitStatus(serverId);
    this.emitEvent({ type: 'servers', data: { reason: 'crashed' } });
    resolveWaiters();

    if (server.autoRestart) {
      this.scheduleAutoRestart(serverId, 'crash');
    } else {
      state.snapshot.lastError = `${crashInfo.summary} Automatic restart is turned off.`;
      this.emitStatus(serverId);
    }
  }

  private scheduleAutoRestart(serverId: string, reason: string): void {
    const state = this.runtimes.get(serverId);
    const server = this.store.getServer(serverId);
    if (!state || !server || this.closed || this.shuttingDown) return;
    const now = Date.now();
    const windowMs = server.restartWindowMinutes * 60_000;
    state.crashHistory = state.crashHistory.filter((t) => now - t < windowMs);
    if (state.crashHistory.length >= server.maxRestarts) {
      state.snapshot.restartAt = null;
      state.snapshot.restartReason = null;
      state.snapshot.lastError = `Stopped automatically: the server crashed ${state.crashHistory.length + 1} times within ${server.restartWindowMinutes} minutes (maximum ${server.maxRestarts} restarts). Automatic restart is paused to prevent a crash loop.`;
      this.logger.warn('crash', `Crash loop protection triggered for ${serverId}`);
      this.activity('crash_loop', `Crash loop protection stopped automatic restarts for "${server.name}"`, serverId);
      this.notify({
        type: 'crash',
        title: `Crash loop detected for ${server.name}`,
        body: `The server crashed ${state.crashHistory.length + 1} times within ${server.restartWindowMinutes} minutes. Automatic restarts were stopped.`,
        serverId,
        serverName: server.name,
      });
      this.emitStatus(serverId);
      return;
    }
    state.crashHistory.push(now);
    const delayMs = Math.max(0, server.restartDelaySeconds * 1000);
    state.snapshot.restartAt = new Date(now + delayMs).toISOString();
    state.snapshot.restartReason = reason;
    this.emitStatus(serverId);
    this.logger.info('server', `Scheduling automatic restart of ${serverId} in ${Math.round(delayMs / 1000)}s`);
    if (state.restartTimer) clearTimeout(state.restartTimer);
    state.restartTimer = setTimeout(() => {
      state.restartTimer = null;
      if (this.closed || this.shuttingDown) return;
      state.snapshot.restartAt = null;
      state.snapshot.restartReason = null;
      const fresh = this.store.getServer(serverId);
      if (!fresh || !fresh.autoRestart) {
        this.emitStatus(serverId);
        return;
      }
      this.store.updateServer(serverId, { restartCount: fresh.restartCount + 1 });
      this.activity('auto_restart', `Automatic restart of "${fresh.name}"`, serverId);
      this.startServer(serverId).catch((e) => {
        const message = errorMessage(e);
        this.logger.error('server', `Automatic restart failed for ${serverId}: ${message}`);
        const st = this.runtimes.get(serverId);
        if (!st) return;
        st.snapshot.status = 'crashed';
        st.snapshot.lastError = `Automatic restart failed: ${message}`;
        this.appendSystemLine(serverId, `Automatic restart failed: ${message}`);
        this.emitStatus(serverId);
        if (!this.closed && !this.shuttingDown) this.scheduleAutoRestart(serverId, 'crash after failed restart');
      });
    }, delayMs);
    state.restartTimer.unref?.();
  }

  private waitForExit(serverId: string, timeoutMs: number): Promise<boolean> {
    const state = this.runtimes.get(serverId);
    if (!state) return Promise.resolve(true);
    if (!state.process) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const waiter = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        state.exitWaiters = state.exitWaiters.filter((w) => w !== waiter);
        resolve(false);
      }, timeoutMs);
      state.exitWaiters.push(waiter);
    });
  }

  async stopServer(serverId: string, opts: { force?: boolean } = {}): Promise<RuntimeSnapshot> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    if (!state.process) {
      if (state.restartTimer) {
        clearTimeout(state.restartTimer);
        state.restartTimer = null;
        state.snapshot.restartAt = null;
        state.snapshot.restartReason = null;
        if (state.snapshot.status === 'crashed') state.snapshot.status = 'stopped';
        this.emitStatus(serverId);
      }
      return cloneSnapshot(state.snapshot);
    }
    if (state.stoppingPromise) {
      await state.stoppingPromise;
      return cloneSnapshot(state.snapshot);
    }
    const child = state.process;
    if (!child) return cloneSnapshot(state.snapshot);
    state.stopRequested = true;
    if (state.restartTimer) {
      clearTimeout(state.restartTimer);
      state.restartTimer = null;
    }
    state.snapshot.restartAt = null;
    state.snapshot.restartReason = null;
    state.snapshot.status = 'stopping';
    this.emitStatus(serverId);

    const finishStop = async () => {
      if (state.stopTimer) clearTimeout(state.stopTimer);
      state.stopTimer = null;
      state.stoppingPromise = null;
    };
    const run = (async () => {
      const exitPromise = this.waitForExit(serverId, 1_000_000);
      if (opts.force) {
        this.appendSystemLine(serverId, 'Force stopping the server...');
        await terminateProcessTree(child, true);
        await Promise.race([exitPromise, delay(8000)]);
        if (state.process) {
          // The process tree did not report an exit; clean up our state.
          state.process = null;
          this.handleExit(serverId, null, null);
        }
        return;
      }
      const sent = writeToProcess(child, 'stop');
      if (!sent) {
        this.appendSystemLine(serverId, 'The server console is not accepting input. Force stopping...');
        await terminateProcessTree(child, true);
        await Promise.race([exitPromise, delay(8000)]);
        if (state.process) {
          state.process = null;
          this.handleExit(serverId, null, null);
        }
        return;
      }
      this.appendSystemLine(serverId, `Stop command sent. Waiting up to ${server.shutdownTimeoutSeconds} seconds...`);
      state.stopTimer = setTimeout(() => {
        if (!state.process) return;
        this.appendSystemLine(serverId, `The server did not stop within ${server.shutdownTimeoutSeconds} seconds. Force stopping it now.`);
        this.logger.warn('server', `Graceful shutdown timed out for ${serverId}; killing process tree`);
        void terminateProcessTree(child, true);
      }, server.shutdownTimeoutSeconds * 1000);
      state.stopTimer.unref?.();
      const exited = await Promise.race([exitPromise, delay((server.shutdownTimeoutSeconds + 20) * 1000).then(() => false)]);
      if (!exited && state.process) {
        this.appendSystemLine(serverId, 'The server process did not respond. Force stopping it now.');
        await terminateProcessTree(child, true);
        await Promise.race([exitPromise, delay(8000)]);
        if (state.process) {
          state.process = null;
          this.handleExit(serverId, null, null);
        }
      }
    })();
    state.stoppingPromise = run.finally(finishStop);
    await state.stoppingPromise;
    return cloneSnapshot(state.snapshot);
  }

  async restartServer(serverId: string): Promise<RuntimeSnapshot> {
    this.getServer(serverId);
    const state = this.stateOf(serverId);
    if (state.process) {
      await this.stopServer(serverId);
    } else if (state.snapshot.status === 'crashed') {
      state.snapshot.status = 'stopped';
    }
    return this.startServer(serverId);
  }

  /** Stop (graceful) + start, used by scheduled restarts. */
  async gracefulRestart(serverId: string, reason = 'Restart'): Promise<RuntimeSnapshot> {
    const server = this.getServer(serverId);
    this.logger.info('server', `${reason} for ${serverId}`);
    this.activity('server_restarting', `${reason}: restarting "${server.name}"`, serverId);
    this.appendSystemLine(serverId, `${reason}: stopping the server...`);
    if (this.stateOf(serverId).process) await this.stopServer(serverId);
    const snapshot = await this.startServer(serverId);
    return snapshot;
  }

  sendRestartWarning(serverId: string, minutes: number): void {
    const state = this.runtimes.get(serverId);
    if (!state?.process || state.snapshot.status !== 'online') return;
    const text = `Server restarting in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
    try {
      writeToProcess(state.process, `say ${text}`);
    } catch {
      // ignore
    }
  }

  async sendCommand(serverId: string, command: unknown): Promise<{ sent: boolean; command: string }> {
    this.getServer(serverId);
    const clean = validateMinecraftCommand(command);
    return this.sendConsoleRaw(serverId, clean);
  }

  private sendConsoleRaw(serverId: string, clean: string): { sent: boolean; command: string } {
    const state = this.stateOf(serverId);
    if (!state.process || !['starting', 'online'].includes(state.snapshot.status)) {
      throw new NomaError('PROCESS_NOT_RUNNING', 'The server is not running.', { hint: 'Start the server first, then send commands.' });
    }
    const ok = writeToProcess(state.process, clean);
    if (!ok) throw new NomaError('PROCESS_NOT_RUNNING', 'The server console is not accepting commands right now.');
    this.appendConsoleLine(serverId, `> ${clean}`, 'stdin', 'command');
    return { sent: true, command: clean };
  }

  // ------------------------------------------------------------------ console

  getConsole(serverId: string, opts: { after?: number; limit?: number } = {}): { lines: ConsoleLine[]; lastSeq: number; running: boolean } {
    this.getServer(serverId);
    const state = this.stateOf(serverId);
    const limit = Math.min(Math.max(opts.limit ?? 500, 1), MAX_CONSOLE_LINES);
    let lines: ConsoleLine[];
    if (typeof opts.after === 'number' && Number.isFinite(opts.after) && opts.after >= 0) {
      lines = state.console.filter((l) => l.seq > opts.after!).slice(0, limit);
    } else {
      lines = state.console.slice(-limit);
    }
    return {
      lines: lines.map((l) => ({ ...l })),
      lastSeq: state.nextSeq - 1,
      running: Boolean(state.process),
    };
  }

  clearConsoleDisplay(serverId: string): { cleared: boolean } {
    this.getServer(serverId);
    const state = this.stateOf(serverId);
    // The display is cleared, the on-disk log is kept. A new sequence offset tells clients to reset.
    state.console = [];
    state.nextSeq += 1;
    state.snapshot.consoleSeq = state.nextSeq - 1;
    this.emitEvent({ type: 'server:console-cleared', data: { serverId } });
    return { cleared: true };
  }

  waitForConsoleLine(serverId: string, predicate: (line: ConsoleLine) => boolean, timeoutMs: number): Promise<boolean> {
    const state = this.runtimes.get(serverId);
    if (!state) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      const listener = (line: ConsoleLine) => {
        if (done) return;
        let matched = false;
        try {
          matched = predicate(line);
        } catch {
          matched = false;
        }
        if (matched) {
          done = true;
          clearTimeout(timer);
          state.consoleListeners.delete(listener);
          resolve(true);
        }
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        state.consoleListeners.delete(listener);
        resolve(false);
      }, timeoutMs);
      state.consoleListeners.add(listener);
    });
  }

  // ------------------------------------------------------------------ players

  async refreshPlayers(serverId: string): Promise<PlayerEntry[]> {
    const server = this.store.getServer(serverId);
    const state = this.runtimes.get(serverId);
    if (!server || !state) return [];
    let worldName = 'world';
    const propsText = await fs.readFile(path.join(server.dir, 'server.properties'), 'utf8').catch(() => null);
    if (propsText) {
      const level = parsePropertiesText(propsText).values['level-name'];
      if (level && !/[\\/]/.test(level) && level !== '.' && level !== '..') worldName = level;
    }
    const entries = await buildPlayerEntries({ serverDir: server.dir, worldName, onlineNames: state.snapshot.playersOnline });
    this.store.replacePlayers(serverId, entries);
    this.emitEvent({ type: 'server:players', data: { serverId } });
    return entries;
  }

  async listPlayers(serverId: string): Promise<PlayerEntry[]> {
    this.getServer(serverId);
    await this.refreshPlayers(serverId);
    return this.store.listPlayers(serverId);
  }

  /** Sends a console command and waits briefly for the server's own reply line. Returns '' when the server did not reply in time. */
  private sendConsoleWithReply(serverId: string, command: string, timeoutMs = 3000): Promise<string> {
    const state = this.stateOf(serverId);
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (reply: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        state.consoleListeners.delete(listener);
        resolve(reply);
      };
      const listener = (line: ConsoleLine) => {
        if (line.stream === 'stdin' || line.level === 'command' || line.level === 'system') return;
        const text = cleanConsoleReply(line.text);
        if (!text || text === command) return;
        finish(text);
      };
      const timer = setTimeout(() => finish(''), timeoutMs);
      timer.unref?.();
      state.consoleListeners.add(listener);
      try {
        this.sendConsoleRaw(serverId, command);
      } catch (e) {
        done = true;
        clearTimeout(timer);
        state.consoleListeners.delete(listener);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  async playerAction(serverId: string, action: PlayerAction, name: unknown, extra: { reason?: string; destination?: string } = {}): Promise<{ sent: boolean; command: string; reply: string; message: string }> {
    const server = this.getServer(serverId);
    const cleanName = validatePlayerName(name);
    const state = this.stateOf(serverId);
    const cleanReason = cleanPlayerReason(extra.reason);
    let command: string;
    switch (action) {
      case 'whitelist-add': command = server.type === 'bedrock' ? `allowlist add ${cleanName}` : `whitelist add ${cleanName}`; break;
      case 'whitelist-remove': command = server.type === 'bedrock' ? `allowlist remove ${cleanName}` : `whitelist remove ${cleanName}`; break;
      case 'op': command = `op ${cleanName}`; break;
      case 'deop': command = `deop ${cleanName}`; break;
      case 'ban': command = buildPlayerCommand({ action: 'ban', name: cleanName, reason: cleanReason }); break;
      case 'unban': command = buildPlayerCommand({ action: 'unban', name: cleanName }); break;
      case 'kick': command = buildPlayerCommand({ action: 'kick', name: cleanName, reason: cleanReason }); break;
      case 'teleport': {
        const dest = typeof extra.destination === 'string' ? extra.destination.trim() : '';
        const okName = /^[A-Za-z0-9_]{1,16}$/.test(dest);
        const okCoords = /^-?\d+(?:\.\d+)? -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?$/.test(dest) && dest.length <= 64;
        if (!okName && !okCoords) {
          throw err.invalid('Enter a player name or coordinates like "100 64 -200".');
        }
        command = `tp ${cleanName} ${dest}`;
        break;
      }
      default:
        throw err.invalid('That player action is not supported.');
    }
    if (!state.process || state.snapshot.status !== 'online') {
      throw new NomaError('PROCESS_NOT_RUNNING', 'Start the server to change players.', {
        hint: 'Minecraft applies player changes through server commands, so the server must be running.',
      });
    }
    const reply = await this.sendConsoleWithReply(serverId, command);
    this.activity('player_action', `${action} ${cleanName} on "${server.name}"`, serverId, { command, reply });
    setTimeout(() => {
      void this.refreshPlayers(serverId).catch(() => undefined);
    }, 1200).unref?.();
    return { sent: true, command, reply, message: reply ? `Server reply: ${reply}` : `Command sent: ${command}` };
  }

  /** Kick, ban, unban and give: real console commands on the running server, with the server's own reply. */
  async playerCommand(
    serverId: string,
    input: { action?: unknown; name?: unknown; reason?: unknown; item?: unknown; count?: unknown },
  ): Promise<{ sent: boolean; command: string; reply: string; message: string }> {
    const server = this.getServer(serverId);
    const action = input.action;
    if (action !== 'ban' && action !== 'unban' && action !== 'kick' && action !== 'give') {
      throw err.invalid('That player command is not supported. Use ban, unban, kick or give.');
    }
    const command = buildPlayerCommand({
      action,
      name: input.name,
      reason: typeof input.reason === 'string' ? input.reason : undefined,
      item: input.item,
      count: input.count,
    });
    const state = this.stateOf(serverId);
    if (!state.process || state.snapshot.status !== 'online') {
      throw new NomaError('PROCESS_NOT_RUNNING', 'Start the server to run player commands.', {
        hint: 'Kick, ban, unban and give are sent to the running server console.',
      });
    }
    const reply = await this.sendConsoleWithReply(serverId, command);
    this.activity('player_action', `${action} ${String(input.name)} on "${server.name}"`, serverId, { command, reply });
    setTimeout(() => {
      void this.refreshPlayers(serverId).catch(() => undefined);
    }, 1200).unref?.();
    return { sent: true, command, reply, message: reply ? `Server reply: ${reply}` : `Command sent: ${command}` };
  }

  // ------------------------------------------------------------------ player data files (inventory and delete)

  private playerDataRunning(serverId: string): boolean {
    const state = this.stateOf(serverId);
    return Boolean(state.process) || ['starting', 'online', 'stopping'].includes(state.snapshot.status);
  }

  private async worldNameOf(server: ServerRecord): Promise<string> {
    const propsText = await fs.readFile(path.join(server.dir, 'server.properties'), 'utf8').catch(() => null);
    if (propsText) {
      const level = parsePropertiesText(propsText).values['level-name'];
      if (level && !/[\\/]/.test(level) && level !== '.' && level !== '..') return level;
    }
    return 'world';
  }

  private async resolvePlayerUuid(serverId: string, name: string): Promise<{ name: string; uuid: string }> {
    const server = this.getServer(serverId);
    await this.refreshPlayers(serverId).catch(() => undefined);
    const entries = this.store.listPlayers(serverId);
    const found = entries.find((p) => p.name.toLowerCase() === name.toLowerCase() && p.uuid);
    if (found?.uuid) return { name: found.name, uuid: found.uuid };
    const cache = await fs.readFile(path.join(server.dir, 'usercache.json'), 'utf8').catch(() => null);
    if (cache) {
      try {
        const list = JSON.parse(cache) as Array<{ name?: unknown; uuid?: unknown }>;
        for (const item of Array.isArray(list) ? list : []) {
          if (typeof item?.name === 'string' && typeof item?.uuid === 'string' && item.name.toLowerCase() === name.toLowerCase()) {
            const uuid = validateUuid(item.uuid);
            if (uuid) return { name: item.name, uuid };
          }
        }
      } catch {
        // ignore a damaged usercache.json
      }
    }
    throw err.invalid(`No UUID was found for ${name}. The player must join the server once first.`);
  }

  async getPlayerInventory(serverId: string, name: unknown): Promise<{ player: string; uuid: string; running: boolean; slots: InventorySlot[]; filePath: string }> {
    const server = this.getServer(serverId);
    const clean = validatePlayerName(name);
    const { name: player, uuid } = await this.resolvePlayerUuid(serverId, clean);
    const worldName = await this.worldNameOf(server);
    const res = await readPlayerInventoryFile(server.dir, worldName, player, uuid);
    return { player, uuid, running: this.playerDataRunning(serverId), slots: res.slots, filePath: res.filePath };
  }

  async editPlayerInventory(
    serverId: string,
    name: unknown,
    change: InventoryChange,
  ): Promise<{ player: string; uuid: string; slots: InventorySlot[]; backupDir: string; message: string }> {
    const server = this.getServer(serverId);
    const clean = validatePlayerName(name);
    if (this.playerDataRunning(serverId)) {
      throw new NomaError('CONFLICT', "Stop the server first. The player's inventory can only be changed while the server is stopped.", {
        hint: 'Stop the server, edit the inventory, then start the server again.',
      });
    }
    const { name: player, uuid } = await this.resolvePlayerUuid(serverId, clean);
    const worldName = await this.worldNameOf(server);
    const res = await editPlayerInventoryFile(server.dir, worldName, player, uuid, change);
    this.activity('player_inventory', `Edited the inventory of ${player} on "${server.name}"`, serverId, { backupDir: res.backupDir });
    setTimeout(() => {
      void this.refreshPlayers(serverId).catch(() => undefined);
    }, 300).unref?.();
    return {
      player,
      uuid,
      slots: res.slots,
      backupDir: res.backupDir,
      message: `Inventory saved for ${player}. The backup of the player file is in ${res.backupDir}`,
    };
  }

  async deletePlayerData(
    serverId: string,
    name: unknown,
    confirm: unknown,
  ): Promise<{ player: string; uuid: string; deleted: string[]; backupDir: string; message: string }> {
    const server = this.getServer(serverId);
    const clean = validatePlayerName(name);
    if (confirm !== true) {
      throw err.invalid(`Confirm that you want to delete the player data of ${clean}. This cannot be undone.`);
    }
    if (this.playerDataRunning(serverId)) {
      throw new NomaError('CONFLICT', 'Stop the server first. Player data can only be deleted while the server is stopped.', {
        hint: 'Stop the server, delete the player data, then start the server again.',
      });
    }
    const { name: player, uuid } = await this.resolvePlayerUuid(serverId, clean);
    const worldName = await this.worldNameOf(server);
    const res = await deletePlayerDataFiles(server.dir, worldName, player, uuid);
    this.activity('player_delete', `Deleted the player data of ${player} on "${server.name}"`, serverId, { backupDir: res.backupDir });
    setTimeout(() => {
      void this.refreshPlayers(serverId).catch(() => undefined);
    }, 300).unref?.();
    return {
      player,
      uuid,
      deleted: res.deleted,
      backupDir: res.backupDir,
      message: `Deleted the player data of ${player}. This cannot be undone. The backup is in ${res.backupDir}`,
    };
  }

  // ------------------------------------------------------------------ configuration

  private async propertiesText(server: ServerRecord): Promise<{ text: string; exists: boolean }> {
    const propsPath = path.join(server.dir, 'server.properties');
    const text = await fs.readFile(propsPath, 'utf8').catch(() => null);
    if (text === null) return { text: initialProperties(server.port, server.name), exists: false };
    return { text, exists: true };
  }

  async getProperties(serverId: string): Promise<PropertiesView & { eulaAccepted: boolean }> {
    const server = this.getServer(serverId);
    const { text } = await this.propertiesText(server);
    const edition = server.type === 'bedrock' ? 'bedrock' : 'java';
    const eulaText = await fs.readFile(path.join(server.dir, 'eula.txt'), 'utf8').catch(() => null);
    return {
      ...buildPropertiesView(path.join(server.dir, 'server.properties'), text, edition),
      eulaAccepted: edition === 'bedrock' ? true : eulaText !== null && isEulaAcceptedText(eulaText),
    };
  }

  async updateProperties(serverId: string, changes: Record<string, unknown>): Promise<{ view: PropertiesView; restartRequired: boolean; message: string }> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    if (changes === null || typeof changes !== 'object' || Array.isArray(changes)) throw err.invalid('The property changes are not valid.');
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(changes)) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw err.invalid(`The value for ${key} is not valid.`);
      clean[key] = String(value);
    }
    const portChange = clean['server-port'];
    if (portChange !== undefined) {
      const newPort = validatePort(portChange);
      if (newPort !== server.port) {
        if (state.process) {
          throw new NomaError('CONFLICT', 'Stop the server before changing its port.', { hint: 'Change the port while the server is stopped, then start it again.' });
        }
        const check = await checkPortFree(newPort, server.type === 'bedrock' ? 'udp' : 'tcp');
        if (!check.free) throw new NomaError('PORT_IN_USE', check.message);
      }
      clean['server-port'] = String(newPort);
    }
    const { text, exists } = await this.propertiesText(server);
    const edition = server.type === 'bedrock' ? 'bedrock' : 'java';
    const newText = setPropertiesText(text, clean, edition);
    const propsPath = path.join(server.dir, 'server.properties');
    await fs.writeFile(propsPath, newText, 'utf8');
    if (clean['server-port'] !== undefined) {
      const newPort = Number(clean['server-port']);
      if (newPort !== server.port) {
        this.store.updateServer(serverId, { port: newPort, updatedAt: new Date().toISOString() });
        this.emitEvent({ type: 'servers', data: { reason: 'port' } });
      }
    }
    const running = Boolean(state.process);
    this.activity('config_changed', `server.properties updated${running ? ' (restart needed)' : ''}`, serverId, { keys: Object.keys(clean) });
    this.logger.info('config', `server.properties updated for ${serverId}`, { keys: Object.keys(clean) });
    void exists;
    return {
      view: buildPropertiesView(propsPath, newText, edition),
      restartRequired: running,
      message: running ? 'Saved. Restart the server to apply the changes.' : 'Saved.',
    };
  }

  async getConfigFile(serverId: string, file: string): Promise<{ file: EditableConfigFile; exists: boolean; content: string }> {
    const server = this.getServer(serverId);
    if (!(EDITABLE_CONFIG_FILES as readonly string[]).includes(file)) throw err.invalid('That configuration file cannot be opened here.');
    const editable = file as EditableConfigFile;
    if (file === 'server.properties') {
      const { text, exists } = await this.propertiesText(server);
      return { file: editable, exists, content: text };
    }
    const res = await readConfigFile(server.dir, editable);
    return { file: editable, exists: res.exists, content: res.content };
  }

  async saveConfigFile(serverId: string, file: string, content: string): Promise<{ saved: boolean; restartRequired: boolean; message: string }> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    if (!(EDITABLE_CONFIG_FILES as readonly string[]).includes(file)) throw err.invalid('That configuration file cannot be saved here.');
    const editable = file as EditableConfigFile;
    if (editable === 'server.properties') {
      // Validate known values and port availability.
      const parsed = parsePropertiesText(content);
      for (const [key, value] of Object.entries(parsed.values)) {
        if (['server-port', 'max-players', 'difficulty', 'gamemode', 'online-mode', 'white-list', 'pvp', 'level-name'].includes(key)) {
          validatePropertyValue(key, value);
        }
      }
      if (parsed.values['server-port'] !== undefined) {
        const newPort = validatePort(parsed.values['server-port']);
        if (newPort !== server.port) {
          if (state.process) throw new NomaError('CONFLICT', 'Stop the server before changing its port.');
          const check = await checkPortFree(newPort, server.type === 'bedrock' ? 'udp' : 'tcp');
          if (!check.free) throw new NomaError('PORT_IN_USE', check.message);
          this.store.updateServer(serverId, { port: newPort, updatedAt: new Date().toISOString() });
          this.emitEvent({ type: 'servers', data: { reason: 'port' } });
        }
      }
    }
    await writeConfigFile(server.dir, editable, content);
    if (editable === 'eula.txt') {
      const accepted = isEulaAcceptedText(content);
      this.store.updateServer(serverId, { eulaAccepted: accepted, updatedAt: new Date().toISOString() });
      this.emitEvent({ type: 'servers', data: { reason: 'updated' } });
    }
    const running = Boolean(state.process);
    this.activity('config_changed', `${editable} saved${running ? ' (restart needed)' : ''}`, serverId);
    this.logger.info('config', `${editable} saved for ${serverId}`);
    return { saved: true, restartRequired: running && editable !== 'eula.txt', message: running ? 'Saved. Restart the server to apply the changes.' : 'Saved.' };
  }

  // ------------------------------------------------------------------ content

  async refreshMods(serverId: string): Promise<ModRecord[]> {
    const server = this.store.getServer(serverId);
    if (!server) return [];
    if (!isModdedType(server.type)) {
      this.store.replaceMods(serverId, []);
      this.emitEvent({ type: 'mods', data: { serverId } });
      return [];
    }
    const mods = await scanMods(server.dir, {
      type: server.type,
      mcVersion: server.mcVersion,
      loaderVersion: server.loaderVersion,
      javaMajor: server.javaMajor,
    });
    this.store.replaceMods(serverId, mods);
    this.emitEvent({ type: 'mods', data: { serverId } });
    return this.store.listMods(serverId);
  }

  async refreshPlugins(serverId: string): Promise<PluginRecord[]> {
    const server = this.store.getServer(serverId);
    if (!server) return [];
    if (!isPluginType(server.type)) {
      this.store.replacePlugins(serverId, []);
      this.emitEvent({ type: 'plugins', data: { serverId } });
      return [];
    }
    const plugins = await scanPlugins(server.dir, { type: server.type, mcVersion: server.mcVersion });
    this.store.replacePlugins(serverId, plugins);
    this.emitEvent({ type: 'plugins', data: { serverId } });
    return this.store.listPlugins(serverId);
  }

  // ------------------------------------------------------------------ backups

  backupDirFor(server: ServerRecord): string {
    const settings = this.store.getSettings();
    if (server.autoBackup.directory) return path.resolve(server.autoBackup.directory);
    if (settings.defaultBackupDirectory) return path.join(path.resolve(settings.defaultBackupDirectory), server.id);
    return path.join(this.paths.backupsDir, server.id);
  }

  async createBackup(serverId: string, opts: { name?: string; note?: string } = {}): Promise<BackupRecord> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    if (state.backupInProgress) {
      throw new NomaError('CONFLICT', 'A backup is already being created for this server.');
    }
    const backupDir = this.backupDirFor(server);
    assertBackupDirOutsideServer(server.dir, backupDir);
    const name = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim().slice(0, 80) : 'Manual backup';
    const note = typeof opts.note === 'string' ? opts.note.replace(/[\r\n\0]/g, ' ').trim().slice(0, 300) : '';
    state.backupInProgress = true;
    const running = Boolean(state.process && state.snapshot.status === 'online' && state.snapshot.ready);
    let saveOffSent = false;
    try {
      if (running) {
        // Pause world writes, flush the world, wait until Minecraft confirms the save, then copy.
        saveOffSent = writeToProcess(state.process, 'save-off');
        writeToProcess(state.process, 'save-all flush');
        this.appendSystemLine(serverId, 'Backup: saving the world...');
        const saved = await this.waitForConsoleLine(serverId, (line) => /Saved the game|Saved the world|All dimensions are saved/i.test(line.text), 20_000);
        if (!saved) {
          this.logger.warn('backup', `save-all did not confirm within 20s for ${serverId}; continuing with the backup`);
        }
      }
      this.logger.info('backup', `Creating backup "${name}" for ${serverId}`, { backupDir });
      const archive = await createBackupArchive({
        serverDir: server.dir,
        backupDir,
        name,
        exclusions: { excludeAbsolutePaths: [backupDir] },
        onProgress: (message) => this.logger.debug('backup', message),
      });
      const record: BackupRecord = {
        id: archive.id,
        serverId,
        name,
        note,
        fileName: archive.fileName,
        filePath: archive.filePath,
        sizeBytes: archive.sizeBytes,
        sha256: archive.sha256,
        mcVersion: server.mcVersion,
        serverType: server.type,
        createdAt: archive.createdAt,
      };
      this.store.insertBackup(record);
      this.emitEvent({ type: 'backups', data: { serverId } });
      this.activity('backup_created', `Backup "${name}" created (${formatBytes(archive.sizeBytes)})`, serverId, { fileName: archive.fileName });
      this.logger.info('backup', `Backup ${archive.fileName} created for ${serverId} (${formatBytes(archive.sizeBytes)})`);
      this.notify({
        type: 'backup',
        title: 'Backup completed',
        body: `${server.name}: ${name} (${formatBytes(archive.sizeBytes)})`,
        serverId,
        serverName: server.name,
      });
      return record;
    } catch (e) {
      const nerr = e instanceof NomaError ? e : new NomaError('BACKUP_FAILED', `The backup failed: ${errorMessage(e)}`);
      this.activity('backup_failed', `Backup failed: ${nerr.message}`, serverId);
      this.logger.error('backup', `Backup failed for ${serverId}: ${nerr.message}`, { details: nerr.details });
      throw nerr;
    } finally {
      if (saveOffSent && state.process) writeToProcess(state.process, 'save-on');
      state.backupInProgress = false;
    }
  }

  listBackups(serverId: string): BackupRecord[] {
    this.getServer(serverId);
    return this.store.listBackups(serverId);
  }

  async deleteBackup(serverId: string, backupId: string): Promise<{ deleted: boolean }> {
    const server = this.getServer(serverId);
    const backup = this.store.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) throw err.notFound('Backup');
    await fs.rm(backup.filePath, { force: true }).catch(() => undefined);
    this.store.deleteBackup(backupId);
    this.emitEvent({ type: 'backups', data: { serverId } });
    this.activity('backup_deleted', `Backup "${backup.name}" deleted`, serverId, { fileName: backup.fileName });
    void server;
    return { deleted: true };
  }

  async pruneBackups(serverId: string, maxCount: number): Promise<{ deleted: number }> {
    const backups = this.store.listBackups(serverId);
    const toDelete = selectBackupsToPrune(backups, maxCount);
    for (const backup of toDelete) {
      await fs.rm(backup.filePath, { force: true }).catch(() => undefined);
      this.store.deleteBackup(backup.id);
    }
    if (toDelete.length > 0) {
      this.emitEvent({ type: 'backups', data: { serverId } });
      this.logger.info('backup', `Retention removed ${toDelete.length} old backup(s) for ${serverId}`);
    }
    return { deleted: toDelete.length };
  }

  getBackupForDownload(serverId: string, backupId: string): BackupRecord {
    this.getServer(serverId);
    const backup = this.store.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) throw err.notFound('Backup');
    return backup;
  }

  /**
   * Restores a backup. The server is stopped first (and restarted afterwards if it was running),
   * a safety backup of the current files is always created first, and the archive is verified
   * before anything is replaced.
   */
  async restoreBackup(serverId: string, backupId: string, opts: { confirm?: boolean } = {}): Promise<BackupRestoreResult> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    const backup = this.store.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) throw err.notFound('Backup');
    if (opts.confirm !== true) throw err.invalid('Restoring a backup needs confirmation.');
    if (state.snapshot.installing) throw new NomaError('CONFLICT', 'Wait for the installation to finish.');
    const fileExists = await fs.stat(backup.filePath).then((s) => s.isFile(), () => false);
    if (!fileExists) {
      throw new NomaError('NOT_FOUND', 'The backup file is missing from the backup folder.', { hint: `Expected: ${backup.filePath}` });
    }
    const wasRunning = Boolean(state.process) || ['online', 'starting'].includes(state.snapshot.status);
    if (state.process) await this.stopServer(serverId);
    if (state.restartTimer) {
      clearTimeout(state.restartTimer);
      state.restartTimer = null;
      state.snapshot.restartAt = null;
    }
    // Safety backup of the current state before anything is replaced.
    const safety = await this.createBackup(serverId, {
      name: 'Safety backup before restore',
      note: `Automatic safety backup created before restoring ${backup.name} (${backup.fileName})`,
    });
    let result: { restoredAt: string; entries: number };
    try {
      result = await restoreBackupArchive({
        backupFilePath: backup.filePath,
        serverDir: server.dir,
        validate: async (stagingDir) => {
          const markers = ['server.jar', 'server.properties', 'eula.txt', 'world', 'libraries'];
          let found = false;
          for (const marker of markers) {
            if (await fs.stat(path.join(stagingDir, marker)).then(() => true, () => false)) {
              found = true;
              break;
            }
          }
          if (!found) {
            throw new NomaError('ARCHIVE_INVALID', 'This archive does not look like a Noma server backup.', {
              hint: 'Choose a backup created by Noma Server Manager.',
            });
          }
        },
      });
    } catch (e) {
      this.activity('restore_failed', `Restore failed: ${errorMessage(e)}`, serverId);
      if (wasRunning) await this.startServer(serverId).catch(() => undefined);
      throw e;
    }

    // Backups leave out the .noma folder, so rebuild the launch metadata from the server record.
    const restoredMeta: NomaMeta = {
      schema: 1,
      type: server.type,
      mcVersion: server.mcVersion,
      loaderVersion: server.loaderVersion,
      build: server.build,
      installMethod: 'jar',
      jarFile: 'server.jar',
      argsFile: null,
      installedAt: new Date().toISOString(),
    };
    if (server.type === 'forge' || server.type === 'neoforge') {
      const argsFile = await findArgsFile(server.dir, server.type, server.mcVersion, server.loaderVersion ?? '');
      if (argsFile) {
        restoredMeta.installMethod = 'installer';
        restoredMeta.jarFile = null;
        restoredMeta.argsFile = argsFile;
      }
    }
    if (!(await fs.stat(path.join(server.dir, 'server.jar')).then(() => true, () => false))) {
      const jars = (await fs.readdir(server.dir).catch(() => [] as string[])).filter((f) => /\.jar$/i.test(f));
      if (jars.length > 0) restoredMeta.jarFile = jars[0]!;
    }
    await fs.mkdir(path.join(server.dir, '.noma'), { recursive: true });
    await fs.writeFile(path.join(server.dir, '.noma', 'server.json'), JSON.stringify(restoredMeta, null, 2), 'utf8');
    // Sync record fields with the restored files.
    const propsText = await fs.readFile(path.join(server.dir, 'server.properties'), 'utf8').catch(() => null);
    const eulaText = await fs.readFile(path.join(server.dir, 'eula.txt'), 'utf8').catch(() => null);
    const patch: Partial<ServerRecord> = {
      eulaAccepted: eulaText !== null && isEulaAcceptedText(eulaText),
      updatedAt: new Date().toISOString(),
    };
    if (propsText) {
      const portValue = Number(parsePropertiesText(propsText).values['server-port']);
      if (Number.isInteger(portValue) && portValue >= 1 && portValue <= 65535) patch.port = portValue;
    }
    this.store.updateServer(serverId, patch);
    state.snapshot.crash = null;
    state.snapshot.lastError = null;
    state.crashHistory = [];
    this.updates.invalidate(serverId);
    this.emitEvent({ type: 'servers', data: { reason: 'restored' } });
    this.emitEvent({ type: 'backups', data: { serverId } });
    this.activity('backup_restored', `Backup "${backup.name}" restored (${result.entries} files)`, serverId, { safetyBackupId: safety.id });
    this.logger.info('backup', `Restored backup ${backup.fileName} for ${serverId}`);
    await Promise.all([
      this.refreshMods(serverId).catch(() => undefined),
      this.refreshPlugins(serverId).catch(() => undefined),
      this.refreshPlayers(serverId).catch(() => undefined),
    ]);
    if (wasRunning) {
      await this.startServer(serverId).catch((e) => {
        this.logger.warn('backup', `Server did not restart after restore: ${errorMessage(e)}`);
      });
    }
    return { restoredBackupId: backup.id, safetyBackupId: safety.id, restoredAt: result.restoredAt };
  }

  // ------------------------------------------------------------------ monitoring

  getMonitoring(serverId: string, rangeMs: number): { history: MetricSample[]; latest: MetricSample | null; network: { rxBytes: number; txBytes: number } | null } {
    this.getServer(serverId);
    const since = Date.now() - Math.min(Math.max(rangeMs, 60_000), 7 * 24 * 3600_000);
    const history = this.store.listMetrics(serverId, since);
    const state = this.stateOf(serverId);
    // Samples are stored in the database, so after a desktop service restart the last stored
    // sample is the latest one until the server runs again and records a new sample.
    const latest = state.lastSample.ts ? state.lastSample : history.length > 0 ? history[history.length - 1]! : null;
    return { history, latest, network: readHostNetworkBytes() };
  }

  // ------------------------------------------------------------------ health, diagnostics, network

  private async serverContentState(server: ServerRecord): Promise<{ java: { runtime: JavaRuntime | null; compatibility: ReturnType<typeof evaluateJavaCompatibility>; error: string | null }; serverFiles: { ok: boolean; detail: string }; world: { exists: boolean; name: string; levelDat: boolean }; eulaAccepted: boolean }> {
    const isBedrock = server.type === 'bedrock';
    let javaRuntime: JavaRuntime | null = null;
    let javaError: string | null = null;
    if (!isBedrock) {
      try {
        javaRuntime = await inspectJava(server.javaPath);
      } catch (e) {
        javaError = e instanceof NomaError ? e.message : errorMessage(e);
      }
    }
    const meta = await readMeta(server.dir);
    let serverFiles = { ok: false, detail: 'The .noma/server.json file is missing. Reinstall the server software.' };
    if (meta) {
      if (isBedrock) {
        const binaryName = process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server';
        const binary = path.join(server.dir, binaryName);
        const ok = await fs.stat(binary).then((s) => s.isFile(), () => false);
        serverFiles = { ok, detail: ok ? `Bedrock server executable found (${binaryName})` : `Bedrock server executable is missing: ${binaryName}` };
      } else if (meta.installMethod === 'jar') {
        const jar = path.join(server.dir, meta.jarFile ?? 'server.jar');
        const ok = await fs.stat(jar).then((s) => s.isFile(), () => false);
        serverFiles = { ok, detail: ok ? `Server jar found (${meta.jarFile ?? 'server.jar'})` : `Server jar is missing: ${meta.jarFile ?? 'server.jar'}` };
      } else {
        const args = path.join(server.dir, meta.argsFile ?? '');
        const ok = Boolean(meta.argsFile) && (await fs.stat(args).then((s) => s.isFile(), () => false));
        serverFiles = { ok, detail: ok ? `Launch file found (${meta.argsFile})` : 'Forge/NeoForge launch file is missing.' };
      }
    }
    const propsText = await fs.readFile(path.join(server.dir, 'server.properties'), 'utf8').catch(() => null);
    const levelName = (propsText ? parsePropertiesText(propsText).values['level-name'] : '') || (isBedrock ? 'Bedrock level' : 'world');
    const worldDir = isBedrock ? path.join(server.dir, 'worlds', levelName) : path.join(server.dir, levelName);
    const worldExists = await fs.stat(worldDir).then((s) => s.isDirectory(), () => false);
    const levelDat = await fs.stat(path.join(worldDir, 'level.dat')).then((s) => s.isFile(), () => false);
    const eulaText = await fs.readFile(path.join(server.dir, 'eula.txt'), 'utf8').catch(() => null);
    let compat;
    if (isBedrock) {
      compat = evaluateJavaCompatibility(server.mcVersion, null);
    } else {
      try {
        const required = await this.majorForVersion(server.mcVersion);
        compat = evaluateJavaCompatibility(server.mcVersion, javaRuntime?.major ?? null, required);
      } catch {
        compat = evaluateJavaCompatibility(server.mcVersion, javaRuntime?.major ?? null);
      }
    }
    return {
      java: { runtime: javaRuntime, compatibility: compat, error: javaError },
      serverFiles,
      world: { exists: worldExists, name: levelName, levelDat },
      eulaAccepted: isBedrock ? true : eulaText !== null && isEulaAcceptedText(eulaText),
    };
  }

  private async portHealth(server: ServerRecord): Promise<{ available: boolean; message: string }> {
    const state = this.stateOf(server.id);
    const running = Boolean(state.process) && ['online', 'starting', 'stopping'].includes(state.snapshot.status);
    if (running) {
      const protocol = server.type === 'bedrock' ? 'udp' : 'tcp';
      const label = protocol.toUpperCase();
      if (server.type === 'bedrock') {
        // Bedrock listens on UDP and does not answer random probe packets. A bind test on 0.0.0.0 can
        // also succeed while Bedrock holds the IPv6 dual-stack socket, so it is not reliable here.
        // The server state comes from the real bedrock_server process and its console output.
        if (state.snapshot.status === 'online') {
          return { available: true, message: `Server is running and has opened ${label} port ${server.port}.` };
        }
        if (state.snapshot.status === 'starting') {
          return { available: false, message: `${label} port ${server.port} is not open yet. The server is still starting.` };
        }
        return { available: false, message: `${label} port ${server.port} may close soon. The server is stopping.` };
      }
      const listening = await isPortListening(server.port, '127.0.0.1', 1200, protocol);
      return listening
        ? { available: true, message: `Server is listening on ${label} port ${server.port}.` }
        : { available: false, message: `${label} port ${server.port} is not answering. The server may still be starting.` };
    }
    const free = await checkPortFree(server.port, server.type === 'bedrock' ? 'udp' : 'tcp');
    return { available: free.free, message: free.message };
  }

  async getHealth(serverId: string): Promise<HealthCheck[]> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    const content = await this.serverContentState(server);
    const port = await this.portHealth(server);
    const info = this.getSystemInfo();
    const checks = await runHealthChecks({
      server,
      runtime: cloneSnapshot(state.snapshot),
      settings: this.store.getSettings(),
      backups: this.store.listBackups(serverId),
      mods: this.store.listMods(serverId),
      plugins: this.store.listPlugins(serverId),
      system: { totalMemoryMb: info.totalMemoryMb, freeMemoryMb: info.freeMemoryMb },
      java: content.java,
      port,
      serverFiles: content.serverFiles,
      world: content.world,
      eulaAccepted: content.eulaAccepted,
      latestCrashLog: state.snapshot.crash?.logFile ?? null,
    });
    return checks;
  }

  async runDiagnostics(serverId: string): Promise<DiagnosticsReport> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    const checks = await this.getHealth(serverId);
    const info = this.getSystemInfo();
    const report = formatDiagnosticsReport(server, cloneSnapshot(state.snapshot), checks, {
      appVersion: this.appVersion,
      platform: process.platform,
      arch: process.arch,
      totalMemoryMb: info.totalMemoryMb,
      freeMemoryMb: info.freeMemoryMb,
    });
    this.logger.info('diagnostics', `Diagnostics for ${serverId}: ${report.summary}`);
    return report;
  }

  async getNetworkInfo(serverId: string): Promise<NetworkInfo> {
    const server = this.getServer(serverId);
    const settings = this.store.getSettings();
    const port = server.port;
    const lan: NetworkInfo['lan'] = [];
    const interfaces = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(interfaces)) {
      for (const addr of addrs ?? []) {
        if (addr.family !== 'IPv4' || addr.internal) continue;
        lan.push({ name: `${name} (${addr.address})`, address: addr.address, addressWithPort: `${addr.address}:${port}`, internal: false });
      }
    }
    let selected: NetworkInfo['lan'][number] | null = null;
    if (settings.lanInterface) {
      selected = lan.find((l) => l.name === settings.lanInterface) ?? null;
    }
    if (!selected) {
      selected =
        lan.find((l) => /^192\.168\./.test(l.address)) ??
        lan.find((l) => /^10\./.test(l.address)) ??
        lan.find((l) => /^172\.(1[6-9]|2\d|3[01])\./.test(l.address)) ??
        lan[0] ??
        null;
    }
    const portHealth = await this.portHealth(server);
    const publicIp = this.externalAccess.getPublicIpStatus();
    // Only a really detected public IPv4 is shown; a LAN address is never presented as public.
    const publicAddress = publicIp.ipv4 ? `${publicIp.ipv4}:${server.port}` : null;
    return {
      port,
      local: `127.0.0.1:${port}`,
      localAddresses: [`127.0.0.1:${port}`, `localhost:${port}`],
      lan,
      selectedInterface: selected?.name ?? null,
      selectedAddress: selected ? `${selected.address}:${port}` : null,
      publicAddress,
      portAvailable: portHealth.available,
      portMessage: portHealth.message,
    };
  }

  async getCrashReport(serverId: string): Promise<{ kind: 'crash-report' | 'latest-log' | 'crash-log'; file: string; content: string } | null> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    const crashReport = await readLatestCrashReport(server.dir);
    if (crashReport) {
      return { kind: 'crash-report', file: crashReport.file, content: crashReport.content };
    }
    if (state.snapshot.crash?.logFile) {
      const content = await fs.readFile(state.snapshot.crash.logFile, 'utf8').catch(() => null);
      if (content !== null) return { kind: 'crash-log', file: state.snapshot.crash.logFile, content };
    }
    const latestLog = await readTailFile(path.join(server.dir, 'logs', 'latest.log'), 256 * 1024);
    if (latestLog !== null) return { kind: 'latest-log', file: path.join(server.dir, 'logs', 'latest.log'), content: latestLog };
    return null;
  }

  async getLatestLog(serverId: string): Promise<{ file: string; content: string } | null> {
    const server = this.getServer(serverId);
    const file = path.join(server.dir, 'logs', 'latest.log');
    const content = await readTailFile(file, 256 * 1024);
    return content === null ? null : { file, content };
  }

  /** Reads the server log tail and returns a plain-language likely cause. */
  async getCrashAnalysis(serverId: string): Promise<{ reason: string; summary: string; details: string[]; tail: string[]; exitCode: number | null; at: string | null }> {
    const server = this.getServer(serverId);
    const state = this.stateOf(serverId);
    const crash = state.snapshot.crash;
    let tailLines: string[] = [];
    if (crash?.tail && crash.tail.length > 0) tailLines = [...crash.tail];
    else {
      const logPath = crash?.logFile ?? path.join(server.dir, 'logs', 'latest.log');
      const content = await readTailFile(logPath, 64 * 1024).catch(() => null);
      if (content) tailLines = content.split(/\r?\n/).filter((l) => l.trim() !== '').slice(-80);
    }
    const analyzed = analyzeCrash(tailLines, crash?.exitCode ?? server.lastExitCode ?? null, server.type);
    const matching = tailLines.filter((l) => /Exception|Error|Caused by:|OutOfMemory|UnsupportedClassVersion|hs_err_pid|SIGKILL|SIGSEGV/i.test(l)).slice(-12);
    return {
      reason: analyzed.reason,
      summary: analyzed.summary,
      details: analyzed.details,
      tail: matching.length > 0 ? matching : tailLines.slice(-12),
      exitCode: crash?.exitCode ?? server.lastExitCode ?? null,
      at: crash?.at ?? server.lastExitAt ?? null,
    };
  }

  // ------------------------------------------------------------------ move server between machines

  /** Exports a server's world and settings as one zip file. */
  async exportServer(serverId: string, destPath: string): Promise<{ filePath: string; sizeBytes: number }> {
    const server = this.getServer(serverId);
    if (typeof destPath !== 'string' || !destPath.trim() || destPath.includes('\0')) throw err.invalid('Choose a destination file.');
    const resolved = path.resolve(destPath);
    if (!resolved.toLowerCase().endsWith('.zip')) throw err.invalid('The export file must end with .zip.');
    const staging = path.join(this.paths.dataDir, 'tmp', `export-${generateId()}`);
    await fs.mkdir(staging, { recursive: true });
    try {
      await fs.cp(server.dir, staging, { recursive: true, errorOnExist: false });
      await fs.mkdir(path.join(staging, '.noma'), { recursive: true });
      await fs.writeFile(path.join(staging, '.noma', 'export.json'), JSON.stringify({ server: { ...server, id: undefined, dir: undefined }, exportedAt: new Date().toISOString(), appVersion: this.appVersion }, null, 2), 'utf8');
      const { createZipFromDirectory } = await import('@noma/backups');
      const result = await createZipFromDirectory(staging, resolved, {});
      return { filePath: resolved, sizeBytes: result.sizeBytes };
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Imports a server previously exported with exportServer. */
  async importServerPackage(filePath: string, name?: string): Promise<ServerRecord> {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) throw err.invalid('Choose an export file.');
    const resolved = path.resolve(filePath);
    const st = await fs.stat(resolved).catch(() => null);
    if (!st?.isFile()) throw err.invalid('The export file was not found.');
    const { extractZipToDirectory } = await import('@noma/backups');
    const destDir = path.join(this.paths.serversDir, `imported-${generateId().slice(0, 6)}`);
    await fs.mkdir(destDir, { recursive: true });
    await extractZipToDirectory(resolved, destDir);
    // Remove export marker after reading optional name.
    const exportJsonPath = path.join(destDir, '.noma', 'export.json');
    let importName = name;
    try {
      const raw = await fs.readFile(exportJsonPath, 'utf8');
      const parsed = JSON.parse(raw) as { server?: { name?: string } };
      if (!importName && parsed?.server?.name) importName = String(parsed.server.name);
    } catch {
      // ignore missing marker
    }
    await fs.rm(path.join(destDir, '.noma', 'export.json'), { force: true }).catch(() => undefined);
    return this.importServer({ path: destDir, name: importName, copyTo: null });
  }

  // ------------------------------------------------------------------ presets

  listPresets(): ServerPreset[] {
    return listServerPresets();
  }

  async createServerFromPreset(presetId: string, input: { name: string; mcVersion: string; dir?: string; javaPath?: string; memoryMb?: number; port?: number; eulaAccepted?: boolean }): Promise<ServerRecord> {
    const preset = listServerPresets().find((p) => p.id === presetId);
    if (!preset) throw err.notFound('Preset');
    const server = await this.createServer({
      name: input.name,
      type: preset.type,
      mcVersion: input.mcVersion,
      dir: input.dir ?? '',
      javaPath: input.javaPath ?? '',
      memoryMb: input.memoryMb ?? preset.memoryMb,
      port: (input.port ?? 25565) as number,
      eulaAccepted: input.eulaAccepted ?? false,
    });
    // Apply preset game settings to server.properties after install? Stored for later; write now if file exists.
    const propsPath = path.join(server.dir, 'server.properties');
    const text = await fs.readFile(propsPath, 'utf8').catch(() => null);
    if (text !== null) {
      const { setPropertiesText } = await import('@noma/minecraft');
      const next = setPropertiesText(text, {
        difficulty: preset.difficulty,
        'gamemode': preset.gamemode,
        pvp: String(preset.pvp),
        'max-players': String(preset.maxPlayers),
      });
      await fs.writeFile(propsPath, next, 'utf8').catch(() => undefined);
    }
    return server;
  }

  // ------------------------------------------------------------------ modpacks

  async searchModpacks(query: string): Promise<unknown[]> {
    const { searchModpacks } = await import('@noma/minecraft');
    return searchModpacks(query);
  }

  async getModpackVersions(projectId: string): Promise<unknown[]> {
    const { getModpackVersions } = await import('@noma/minecraft');
    return getModpackVersions(projectId);
  }

  async prepareUninstall(removeAllData: boolean): Promise<{ ok: boolean; message: string }> {
    await this.shutdown();
    if (removeAllData) {
      try {
        await fs.rm(this.dataDir, { recursive: true, force: true });
      } catch (e) {
        this.logger?.warn?.('manager', `Could not remove data dir: ${errorMessage(e)}`);
      }
    }
    return { ok: true, message: removeAllData ? 'Noma data removed.' : 'Noma data kept.' };
  }

  async installModpack(serverId: string, downloadUrl: string, sha512: string | null): Promise<{ installed: boolean; message: string }> {
    const server = this.getServer(serverId);
    const { installModpack } = await import('@noma/minecraft');
    const result = await installModpack(server.dir, downloadUrl, sha512, (msg) => this.logger.info('modpack', msg));
    await this.refreshMods(serverId).catch(() => undefined);
    await this.refreshPlugins(serverId).catch(() => undefined);
    this.activity('modpack_installed', `Modpack installed for "${server.name}"`, serverId);
    return result;
  }

  // ------------------------------------------------------------------ worlds

  async listWorlds(serverId: string): Promise<WorldInfo[]> {
    const server = this.getServer(serverId);
    return listWorlds(server);
  }

  private worldChangeGuard(server: ServerRecord): void {
    assertStoppedForWorldChange(this.stateOf(server.id).process !== null);
  }

  async renameWorld(serverId: string, folder: string, newName: string): Promise<WorldInfo[]> {
    const server = this.getServer(serverId);
    this.worldChangeGuard(server);
    const res = await renameWorldFolder(server, folder, newName, false);
    this.activity('world_renamed', `World "${folder}" renamed to "${newName}"`, serverId);
    void res;
    return listWorlds(server);
  }

  async deleteWorld(serverId: string, folder: string, opts: { confirm?: boolean } = {}): Promise<WorldInfo[]> {
    const server = this.getServer(serverId);
    if (opts.confirm !== true) throw err.invalid('Deleting a world needs confirmation.');
    this.worldChangeGuard(server);
    await deleteWorldFolder(server, folder, false);
    this.activity('world_deleted', `World "${folder}" deleted`, serverId);
    return listWorlds(server);
  }

  async replaceWorld(serverId: string, folder: string, archivePath: string): Promise<WorldInfo[]> {
    const server = this.getServer(serverId);
    if (typeof archivePath !== 'string' || !path.isAbsolute(archivePath) || archivePath.includes('\0')) {
      throw err.invalid('Choose a zip file with the new world.');
    }
    this.worldChangeGuard(server);
    // Keep a safety backup before replacing a world, and confirm the archive is valid first.
    const safety = await this.createBackup(serverId, { name: 'Safety backup before world replace', note: `Automatic safety backup before replacing world "${folder}"` });
    await replaceWorldFromArchive(server, folder, path.resolve(archivePath), false);
    this.activity('world_replaced', `World "${folder}" replaced from ${path.basename(archivePath)} (safety backup ${safety.fileName})`, serverId);
    return listWorlds(server);
  }

  // ------------------------------------------------------------------ notifications & activity

  listNotifications(limit = 50): NotificationRecord[] {
    return this.store.listNotifications(limit);
  }

  markNotificationsRead(ids?: string[]): void {
    this.store.markNotificationsRead(ids);
  }

  clearNotifications(): void {
    this.store.clearNotifications();
  }

  listActivity(limit = 100, serverId?: string): ActivityLogRecord[] {
    return this.store.listActivity(limit, serverId);
  }

  // ------------------------------------------------------------------ updates

  checkUpdates(serverId: string): Promise<UpdateCheckResult> {
    return this.updates.check(serverId);
  }

  applyUpdate(serverId: string, kind: UpdateApplyResultKind, id: string): Promise<UpdateApplyResult> {
    return this.updates.apply(serverId, kind, id);
  }

  // ------------------------------------------------------------------ shutdown

  async shutdown(): Promise<void> {
    if (this.closed || this.shuttingDown) return;
    this.shuttingDown = true;
    this.scheduler.stop();
    try {
      await this.externalAccess.shutdown();
    } catch (e) {
      this.logger.warn('external', `External access shutdown failed: ${errorMessage(e)}`);
    }
    this.logger.info('manager', 'Shutting down; stopping running servers...');
    const stops: Array<Promise<unknown>> = [];
    for (const [id, state] of this.runtimes) {
      if (state.restartTimer) {
        clearTimeout(state.restartTimer);
        state.restartTimer = null;
      }
      if (state.process) {
        state.stopRequested = true;
        stops.push(
          (async () => {
            const maxWait = Math.min(state.snapshot.status === 'online' ? 30 : 10, 30) * 1000 + 10_000;
            const exited = this.waitForExit(id, maxWait);
            const child = state.process;
            if (child) {
              writeToProcess(child, 'stop');
              const done = await Promise.race([exited, delay(maxWait + 5000).then(() => false)]);
              if (!done && state.process) {
                await terminateProcessTree(child, true);
                await Promise.race([this.waitForExit(id, 5000), delay(5500)]);
              }
            }
          })().catch((e) => this.logger.warn('manager', `Could not stop ${id} cleanly: ${errorMessage(e)}`)),
        );
      }
      this.clearRuntimeTimers(state);
    }
    await Promise.all(stops);
    this.closed = true;
    try {
      await this.db.flush();
      await this.db.close();
    } catch (e) {
      this.logger.warn('manager', `Database close failed: ${errorMessage(e)}`);
    }
    this.logger.info('manager', 'Shutdown complete');
    await this.logger.close();
  }
}

export type UpdateApplyResultKind = 'server' | 'mc' | 'mod' | 'plugin';

function delay(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    t.unref?.();
  });
}

function maskWebhookUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const id = parts[2] ?? '';
    const token = parts[3] ?? '';
    const last4 = token.slice(-4);
    return `${parsed.origin}/api/webhooks/${id}/••••••••${last4}`;
  } catch {
    return maskSecret(url);
  }
}

function toJavaStartError(e: unknown, javaPath: string, prefix: string): NomaError {
  if (e instanceof NomaError) {
    if (e.code === 'JAVA_NOT_FOUND') {
      return new NomaError('JAVA_NOT_FOUND', `${prefix} The Java executable was not found.`, {
        hint: `Selected Java: ${javaPath}\nTry selecting another Java installation.`,
        details: e.details,
      });
    }
    return new NomaError(e.code, `${prefix} ${e.message}`, {
      hint: `Selected Java: ${javaPath}\nTry selecting another Java installation.`,
      details: e.details,
    });
  }
  return new NomaError('JAVA_NOT_FOUND', `${prefix} ${errorMessage(e)}`, { hint: `Selected Java: ${javaPath}` });
}

/** Async helper used in a sync context for a plain absolute path check. */
function awaitlessJavaPath(input: unknown): string {
  if (typeof input !== 'string' || input.includes('\0') || input.length === 0 || input.length > 600) {
    throw err.invalid('The Java path is not valid.');
  }
  if (!path.isAbsolute(input)) throw err.invalid('The Java path must be a full path.');
  return path.resolve(input);
}

async function readTailFile(file: string, maxBytes: number): Promise<string | null> {
  try {
    const st = await fs.stat(file);
    const size = Math.min(st.size, maxBytes);
    const handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(size);
    try {
      await handle.read(buf, 0, size, st.size - size);
    } finally {
      await handle.close();
    }
    let text = buf.toString('utf8');
    if (size < st.size) {
      const nl = text.indexOf('\n');
      if (nl !== -1) text = text.slice(nl + 1);
    }
    return text;
  } catch {
    return null;
  }
}


