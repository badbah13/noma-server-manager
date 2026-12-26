import {
  DEFAULT_PUBLIC_IP_PROVIDERS,
  NOTIFICATION_TYPES,
  generateId,
  type ActivityLogRecord,
  type AppSettings,
  type AutoBackupConfig,
  type BackupRecord,
  type MetricSample,
  type ModRecord,
  type NotificationRecord,
  type NotificationType,
  type PlayerEntry,
  type PluginRecord,
  type PublicIpHistoryEntry,
  type ScheduleTask,
  type ServerProfile,
  type ServerRecord,
  type ServerType,
} from '@noma/shared';
import { REMOTE_API_PORT } from './remote-access';
import type { Database } from '@noma/database';
import type { SqlValue } from 'sql.js';

type Row = Record<string, SqlValue>;

export interface ExternalAccessRow {
  serverId: string;
  config: Record<string, unknown>;
  tunnelId: string | null;
  tunnelSecretEnc: string | null;
  lastTest: Record<string, unknown> | null;
  updatedAt: string;
}

const str = (v: SqlValue | undefined): string => (v === null || v === undefined ? '' : String(v));
const strOrNull = (v: SqlValue | undefined): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: SqlValue | undefined, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const numOrNull = (v: SqlValue | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const bool = (v: SqlValue | undefined): boolean => Number(v) === 1;
const json = <T>(v: SqlValue | undefined, fallback: T): T => {
  if (typeof v !== 'string' || v === '') return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  accentColor: null,
  animationIntensity: 'full',
  reduceMotion: false,
  followSystemTheme: true,
  fontFamily: 'sans',
  consoleFontFamily: 'mono',
  textScale: 100,
  customThemes: [],
  activeCustomThemeId: null,
  autoStartOnBoot: false,
  autoStartServerIds: [],
  tourCompleted: false,
  defaultJavaPath: null,
  notifications: {
    crash: true,
    backup: true,
    started: false,
    stopped: false,
    player_join: false,
    disk_low: true,
    update_available: true,
    schedule: false,
  },
  defaultBackupDirectory: null,
  maxUploadBytes: 100 * 1024 * 1024,
  lanInterface: null,
  setupCompleted: false,
  lastServerId: null,
  diskLowThresholdMb: 1024,
  publicIpProviders: [...DEFAULT_PUBLIC_IP_PROVIDERS],
  connectivityProbeUrl: null,
  tunnelRelayUrl: null,
  ipCheckIntervalMinutes: 15,
  remoteEnabled: false,
  remotePasscode: '',
  remoteLockedUntil: 0,
  remoteIp: '',
  remotePort: REMOTE_API_PORT,
};

const SERVER_COLUMNS: Record<Exclude<keyof ServerRecord, 'edition' | 'transport'>, string> = {
  id: 'id',
  name: 'name',
  type: 'type',
  mcVersion: 'mc_version',
  loaderVersion: 'loader_version',
  build: 'build',
  dir: 'dir',
  javaPath: 'java_path',
  javaMajor: 'java_major',
  memoryMb: 'memory_mb',
  jvmArgs: 'jvm_args',
  startupArgs: 'startup_args',
  env: 'env',
  port: 'port',
  eulaAccepted: 'eula_accepted',
  autoRestart: 'auto_restart',
  maxRestarts: 'max_restarts',
  restartWindowMinutes: 'restart_window_minutes',
  restartDelaySeconds: 'restart_delay_seconds',
  restartEveryHours: 'restart_every_hours',
  shutdownTimeoutSeconds: 'shutdown_timeout_seconds',
  autoBackup: 'auto_backup',
  profileId: 'profile_id',
  installed: 'installed',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  lastStartedAt: 'last_started_at',
  lastExitCode: 'last_exit_code',
  lastExitAt: 'last_exit_at',
  crashCount: 'crash_count',
  restartCount: 'restart_count',
  importSource: 'import_source',
};

function toSqlValue(field: keyof ServerRecord, value: unknown): SqlValue {
  if (value === null || value === undefined) return field === 'autoBackup' || field === 'jvmArgs' || field === 'startupArgs' || field === 'env' ? 'null' : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function rowToServer(row: Row): ServerRecord {
  return {
    id: str(row.id),
    name: str(row.name),
    type: str(row.type) as ServerType,
    edition: (str(row.type) === 'bedrock' ? 'bedrock' : 'java') as ServerRecord['edition'],
    transport: (str(row.type) === 'bedrock' ? 'udp' : 'tcp') as ServerRecord['transport'],
    mcVersion: str(row.mc_version),
    loaderVersion: strOrNull(row.loader_version),
    build: strOrNull(row.build),
    dir: str(row.dir),
    javaPath: str(row.java_path),
    javaMajor: numOrNull(row.java_major),
    memoryMb: num(row.memory_mb, 2048),
    jvmArgs: json<string[]>(row.jvm_args, []),
    startupArgs: json<string[]>(row.startup_args, []),
    env: json<Record<string, string>>(row.env, {}),
    port: num(row.port, 25565),
    eulaAccepted: bool(row.eula_accepted),
    autoRestart: bool(row.auto_restart),
    maxRestarts: num(row.max_restarts, 3),
    restartWindowMinutes: num(row.restart_window_minutes, 10),
    restartDelaySeconds: num(row.restart_delay_seconds, 10),
    restartEveryHours: num(row.restart_every_hours, 0),
    shutdownTimeoutSeconds: num(row.shutdown_timeout_seconds, 30),
    autoBackup: json<AutoBackupConfig>(row.auto_backup, { enabled: false, everyHours: 24, maxBackups: 10, directory: null }),
    profileId: strOrNull(row.profile_id),
    installed: bool(row.installed),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
    lastStartedAt: strOrNull(row.last_started_at),
    lastExitCode: numOrNull(row.last_exit_code),
    lastExitAt: strOrNull(row.last_exit_at),
    crashCount: num(row.crash_count, 0),
    restartCount: num(row.restart_count, 0),
    importSource: strOrNull(row.import_source),
  };
}

function rowToProfile(row: Row): ServerProfile {
  return {
    id: str(row.id),
    name: str(row.name),
    description: str(row.description),
    javaPath: strOrNull(row.java_path),
    javaMajor: numOrNull(row.java_major),
    memoryMb: numOrNull(row.memory_mb),
    jvmArgs: row.jvm_args === null ? null : json<string[]>(row.jvm_args, []),
    startupArgs: row.startup_args === null ? null : json<string[]>(row.startup_args, []),
    env: row.env === null ? null : json<Record<string, string>>(row.env, {}),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

function rowToPlayer(row: Row): PlayerEntry {
  return {
    name: str(row.name),
    uuid: strOrNull(row.uuid),
    online: bool(row.online),
    op: bool(row.op),
    opLevel: numOrNull(row.op_level),
    whitelisted: bool(row.whitelisted),
    banned: bool(row.banned),
    banReason: strOrNull(row.ban_reason),
    banExpires: strOrNull(row.ban_expires),
    lastSeen: strOrNull(row.last_seen),
    playtimeSeconds: numOrNull(row.playtime_seconds),
    source: (str(row.source) || 'usercache') as PlayerEntry['source'],
  };
}

function rowToBackup(row: Row): BackupRecord {
  return {
    id: str(row.id),
    serverId: str(row.server_id),
    name: str(row.name),
    note: str(row.note),
    fileName: str(row.file_name),
    filePath: str(row.file_path),
    sizeBytes: num(row.size_bytes),
    sha256: str(row.sha256),
    mcVersion: str(row.mc_version),
    serverType: str(row.server_type) as ServerType,
    createdAt: str(row.created_at),
  };
}

function rowToMod(row: Row): ModRecord {
  return {
    fileName: str(row.file_name),
    name: str(row.name),
    version: str(row.version),
    modId: strOrNull(row.mod_id),
    mcVersions: json<string[]>(row.mc_versions, []),
    loaders: json<string[]>(row.loaders, []),
    description: strOrNull(row.description),
    authors: json<string[]>(row.authors, []),
    enabled: bool(row.enabled),
    sizeBytes: num(row.size_bytes),
    modifiedAt: str(row.modified_at ?? ''),
    compatible: row.compatible === null || row.compatible === undefined ? null : bool(row.compatible),
    issues: json<string[]>(row.issues, []),
    sha1: null,
    sha512: strOrNull(row.sha512),
    source: (str(row.source) || 'local') as ModRecord['source'],
    projectId: strOrNull(row.project_id),
  };
}

function rowToPlugin(row: Row): PluginRecord {
  return {
    fileName: str(row.file_name),
    name: str(row.name),
    version: str(row.version),
    apiVersion: strOrNull(row.api_version),
    description: strOrNull(row.description),
    authors: json<string[]>(row.authors, []),
    mcVersions: json<string[]>(row.mc_versions, []),
    enabled: bool(row.enabled),
    sizeBytes: num(row.size_bytes),
    modifiedAt: str(row.modified_at ?? ''),
    compatible: row.compatible === null || row.compatible === undefined ? null : bool(row.compatible),
    issues: json<string[]>(row.issues, []),
    sha1: null,
    sha512: strOrNull(row.sha512),
    source: (str(row.source) || 'local') as PluginRecord['source'],
    projectId: strOrNull(row.project_id),
  };
}

function rowToTask(row: Row): ScheduleTask {
  return {
    id: str(row.id),
    serverId: str(row.server_id),
    name: str(row.name),
    kind: str(row.kind) as ScheduleTask['kind'],
    cron: str(row.cron),
    payload: json<Record<string, unknown>>(row.payload, {}),
    enabled: bool(row.enabled),
    lastRunAt: strOrNull(row.last_run_at),
    lastResult: strOrNull(row.last_result),
    createdAt: str(row.created_at),
  };
}

function rowToNotification(row: Row): NotificationRecord {
  return {
    id: str(row.id),
    serverId: strOrNull(row.server_id),
    type: str(row.type) as NotificationType,
    title: str(row.title),
    body: str(row.body),
    read: bool(row.read),
    createdAt: str(row.created_at),
  };
}

function rowToActivity(row: Row): ActivityLogRecord {
  return {
    id: str(row.id),
    serverId: strOrNull(row.server_id),
    type: str(row.type),
    message: str(row.message),
    meta: row.meta === null ? null : json<Record<string, unknown>>(row.meta, {}),
    createdAt: str(row.created_at),
  };
}

/** Typed persistence layer on top of the SQLite database. */
export class Store {
  constructor(private readonly db: Database) {}

  // ---------------------------------------------------------------- servers
  listServers(): ServerRecord[] {
    return this.db.all<Row>('SELECT * FROM servers ORDER BY created_at ASC').map(rowToServer);
  }

  getServer(id: string): ServerRecord | null {
    const row = this.db.get<Row>('SELECT * FROM servers WHERE id = ?', [id]);
    return row ? rowToServer(row) : null;
  }

  insertServer(record: ServerRecord): void {
    const fields = Object.keys(SERVER_COLUMNS) as Array<Exclude<keyof ServerRecord, 'edition' | 'transport'>>;
    const cols = fields.map((f) => SERVER_COLUMNS[f]);
    const placeholders = fields.map(() => '?');
    const values = fields.map((f) => toSqlValue(f, record[f]));
    this.db.run(`INSERT INTO servers (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`, values);
  }

  updateServer(id: string, patch: Partial<ServerRecord>): ServerRecord {
    const fields = (Object.keys(patch) as Array<Exclude<keyof ServerRecord, 'edition' | 'transport'>>).filter((f) => f !== 'id' && f in SERVER_COLUMNS);
    if (fields.length > 0) {
      const sets = fields.map((f) => `${SERVER_COLUMNS[f]} = ?`);
      const values = fields.map((f) => toSqlValue(f, patch[f]));
      values.push(id);
      this.db.run(`UPDATE servers SET ${sets.join(', ')} WHERE id = ?`, values);
    }
    const updated = this.getServer(id);
    if (!updated) throw new Error(`Server ${id} not found after update`);
    return updated;
  }

  deleteServer(id: string): void {
    const tables = ['players', 'backups', 'mods', 'plugins', 'scheduled_tasks', 'server_metrics'];
    this.db.transaction(() => {
      for (const table of tables) this.db.run(`DELETE FROM ${table} WHERE server_id = ?`, [id]);
      this.db.run('DELETE FROM servers WHERE id = ?', [id]);
    });
  }

  // ---------------------------------------------------------------- profiles
  listProfiles(): ServerProfile[] {
    return this.db.all<Row>('SELECT * FROM server_profiles ORDER BY name COLLATE NOCASE').map(rowToProfile);
  }

  getProfile(id: string): ServerProfile | null {
    const row = this.db.get<Row>('SELECT * FROM server_profiles WHERE id = ?', [id]);
    return row ? rowToProfile(row) : null;
  }

  insertProfile(p: ServerProfile): void {
    this.db.run(
      `INSERT INTO server_profiles (id, name, description, java_path, java_major, memory_mb, jvm_args, startup_args, env, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.id, p.name, p.description, p.javaPath, p.javaMajor, p.memoryMb,
        p.jvmArgs === null ? null : JSON.stringify(p.jvmArgs),
        p.startupArgs === null ? null : JSON.stringify(p.startupArgs),
        p.env === null ? null : JSON.stringify(p.env),
        p.createdAt, p.updatedAt,
      ],
    );
  }

  updateProfile(p: ServerProfile): void {
    this.db.run(
      `UPDATE server_profiles SET name = ?, description = ?, java_path = ?, java_major = ?, memory_mb = ?, jvm_args = ?, startup_args = ?, env = ?, updated_at = ? WHERE id = ?`,
      [
        p.name, p.description, p.javaPath, p.javaMajor, p.memoryMb,
        p.jvmArgs === null ? null : JSON.stringify(p.jvmArgs),
        p.startupArgs === null ? null : JSON.stringify(p.startupArgs),
        p.env === null ? null : JSON.stringify(p.env),
        p.updatedAt, p.id,
      ],
    );
  }

  deleteProfile(id: string): void {
    this.db.run('DELETE FROM server_profiles WHERE id = ?', [id]);
  }

  // ---------------------------------------------------------------- players
  replacePlayers(serverId: string, players: PlayerEntry[]): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run('DELETE FROM players WHERE server_id = ?', [serverId]);
      for (const p of players) {
        this.db.run(
          `INSERT OR REPLACE INTO players (server_id, name_key, name, uuid, online, op, op_level, whitelisted, banned, ban_reason, ban_expires, last_seen, playtime_seconds, source, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            serverId, p.name.toLowerCase(), p.name, p.uuid, p.online ? 1 : 0, p.op ? 1 : 0, p.opLevel, p.whitelisted ? 1 : 0,
            p.banned ? 1 : 0, p.banReason, p.banExpires, p.lastSeen, p.playtimeSeconds, p.source, now,
          ],
        );
      }
    });
  }

  listPlayers(serverId: string): PlayerEntry[] {
    return this.db.all<Row>('SELECT * FROM players WHERE server_id = ?', [serverId]).map(rowToPlayer);
  }

  // ---------------------------------------------------------------- backups
  insertBackup(b: BackupRecord): void {
    this.db.run(
      `INSERT INTO backups (id, server_id, name, note, file_name, file_path, size_bytes, sha256, mc_version, server_type, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [b.id, b.serverId, b.name, b.note, b.fileName, b.filePath, b.sizeBytes, b.sha256, b.mcVersion, b.serverType, b.createdAt],
    );
  }

  listBackups(serverId: string): BackupRecord[] {
    return this.db
      .all<Row>('SELECT * FROM backups WHERE server_id = ? ORDER BY created_at DESC', [serverId])
      .map(rowToBackup);
  }

  getBackup(id: string): BackupRecord | null {
    const row = this.db.get<Row>('SELECT * FROM backups WHERE id = ?', [id]);
    return row ? rowToBackup(row) : null;
  }

  deleteBackup(id: string): void {
    this.db.run('DELETE FROM backups WHERE id = ?', [id]);
  }

  // ---------------------------------------------------------------- mods
  replaceMods(serverId: string, mods: ModRecord[]): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run('DELETE FROM mods WHERE server_id = ?', [serverId]);
      for (const m of mods) {
        this.db.run(
          `INSERT OR REPLACE INTO mods (server_id, file_name, name, version, mod_id, mc_versions, loaders, description, authors, enabled, size_bytes, modified_at, compatible, issues, sha512, source, project_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            serverId, m.fileName, m.name, m.version, m.modId, JSON.stringify(m.mcVersions), JSON.stringify(m.loaders), m.description,
            JSON.stringify(m.authors), m.enabled ? 1 : 0, m.sizeBytes, m.modifiedAt, m.compatible === null ? null : m.compatible ? 1 : 0,
            JSON.stringify(m.issues), m.sha512, m.source, m.projectId, now,
          ],
        );
      }
    });
  }

  listMods(serverId: string): ModRecord[] {
    return this.db.all<Row>('SELECT * FROM mods WHERE server_id = ? ORDER BY name COLLATE NOCASE', [serverId]).map(rowToMod);
  }

  // ---------------------------------------------------------------- plugins
  replacePlugins(serverId: string, plugins: PluginRecord[]): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run('DELETE FROM plugins WHERE server_id = ?', [serverId]);
      for (const p of plugins) {
        this.db.run(
          `INSERT OR REPLACE INTO plugins (server_id, file_name, name, version, api_version, description, authors, mc_versions, enabled, size_bytes, modified_at, compatible, issues, sha512, source, project_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            serverId, p.fileName, p.name, p.version, p.apiVersion, p.description, JSON.stringify(p.authors), JSON.stringify(p.mcVersions),
            p.enabled ? 1 : 0, p.sizeBytes, p.modifiedAt, p.compatible === null ? null : p.compatible ? 1 : 0, JSON.stringify(p.issues),
            p.sha512, p.source, p.projectId, now,
          ],
        );
      }
    });
  }

  listPlugins(serverId: string): PluginRecord[] {
    return this.db.all<Row>('SELECT * FROM plugins WHERE server_id = ? ORDER BY name COLLATE NOCASE', [serverId]).map(rowToPlugin);
  }

  // ---------------------------------------------------------------- tasks
  listTasks(serverId?: string): ScheduleTask[] {
    const rows = serverId
      ? this.db.all<Row>('SELECT * FROM scheduled_tasks WHERE server_id = ? ORDER BY created_at ASC', [serverId])
      : this.db.all<Row>('SELECT * FROM scheduled_tasks ORDER BY created_at ASC');
    return rows.map(rowToTask);
  }

  getTask(id: string): ScheduleTask | null {
    const row = this.db.get<Row>('SELECT * FROM scheduled_tasks WHERE id = ?', [id]);
    return row ? rowToTask(row) : null;
  }

  insertTask(task: ScheduleTask): void {
    this.db.run(
      `INSERT INTO scheduled_tasks (id, server_id, name, kind, cron, payload, enabled, last_run_at, last_result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [task.id, task.serverId, task.name, task.kind, task.cron, JSON.stringify(task.payload), task.enabled ? 1 : 0, task.lastRunAt, task.lastResult, task.createdAt],
    );
  }

  updateTask(id: string, patch: Partial<ScheduleTask>): void {
    const cols: Record<string, string> = {
      name: 'name',
      kind: 'kind',
      cron: 'cron',
      payload: 'payload',
      enabled: 'enabled',
      lastRunAt: 'last_run_at',
      lastResult: 'last_result',
    };
    const sets: string[] = [];
    const values: SqlValue[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const col = cols[key];
      if (!col) continue;
      sets.push(`${col} = ?`);
      if (key === 'payload') values.push(JSON.stringify(value));
      else if (key === 'enabled') values.push(value ? 1 : 0);
      else values.push((value ?? null) as SqlValue);
    }
    if (sets.length === 0) return;
    values.push(id);
    this.db.run(`UPDATE scheduled_tasks SET ${sets.join(', ')} WHERE id = ?`, values);
  }

  deleteTask(id: string): void {
    this.db.run('DELETE FROM scheduled_tasks WHERE id = ?', [id]);
  }

  // ---------------------------------------------------------------- notifications
  insertNotification(n: NotificationRecord): void {
    this.db.run('INSERT INTO notifications (id, server_id, type, title, body, read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      n.id, n.serverId, n.type, n.title, n.body, n.read ? 1 : 0, n.createdAt,
    ]);
  }

  listNotifications(limit = 50): NotificationRecord[] {
    return this.db.all<Row>('SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?', [Math.min(Math.max(limit, 1), 500)]).map(rowToNotification);
  }

  markNotificationsRead(ids?: string[]): void {
    if (ids && ids.length > 0) {
      for (const id of ids) this.db.run('UPDATE notifications SET read = 1 WHERE id = ?', [id]);
    } else {
      this.db.run('UPDATE notifications SET read = 1 WHERE read = 0');
    }
  }

  clearNotifications(): void {
    this.db.run('DELETE FROM notifications');
  }

  // ---------------------------------------------------------------- activity
  addActivity(type: string, message: string, serverId: string | null = null, meta?: Record<string, unknown>): ActivityLogRecord {
    const record: ActivityLogRecord = {
      id: generateId('act_'),
      serverId,
      type,
      message,
      meta: meta ?? null,
      createdAt: new Date().toISOString(),
    };
    this.db.run('INSERT INTO activity_logs (id, server_id, type, message, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
      record.id, record.serverId, record.type, record.message, record.meta ? JSON.stringify(record.meta) : null, record.createdAt,
    ]);
    // Keep the table from growing forever.
    this.db.run(`DELETE FROM activity_logs WHERE id NOT IN (SELECT id FROM activity_logs ORDER BY created_at DESC LIMIT 5000)`);
    return record;
  }

  listActivity(limit = 100, serverId?: string): ActivityLogRecord[] {
    const lim = Math.min(Math.max(limit, 1), 500);
    const rows = serverId
      ? this.db.all<Row>('SELECT * FROM activity_logs WHERE server_id = ? ORDER BY created_at DESC LIMIT ?', [serverId, lim])
      : this.db.all<Row>('SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT ?', [lim]);
    return rows.map(rowToActivity);
  }

  // ---------------------------------------------------------------- external access
  getExternalAccessRow(serverId: string): ExternalAccessRow | null {
    const row = this.db.get<Row>('SELECT * FROM external_access WHERE server_id = ?', [serverId]);
    if (!row) return null;
    return {
      serverId: str(row.server_id),
      config: json<Record<string, unknown>>(row.config, {}),
      tunnelId: strOrNull(row.tunnel_id),
      tunnelSecretEnc: strOrNull(row.tunnel_secret_enc),
      lastTest: row.last_test === null ? null : json<Record<string, unknown>>(row.last_test, {}),
      updatedAt: str(row.updated_at),
    };
  }

  saveExternalAccessRow(row: ExternalAccessRow): void {
    this.db.run(
      `INSERT INTO external_access (server_id, config, tunnel_id, tunnel_secret_enc, last_test, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(server_id) DO UPDATE SET config = excluded.config, tunnel_id = excluded.tunnel_id,
         tunnel_secret_enc = excluded.tunnel_secret_enc, last_test = excluded.last_test, updated_at = excluded.updated_at`,
      [
        row.serverId,
        JSON.stringify(row.config),
        row.tunnelId,
        row.tunnelSecretEnc,
        row.lastTest ? JSON.stringify(row.lastTest) : null,
        row.updatedAt,
      ],
    );
  }

  deleteExternalAccessRow(serverId: string): void {
    this.db.run('DELETE FROM external_access WHERE server_id = ?', [serverId]);
  }

  recordPublicIp(ip: string, family: 'ipv4' | 'ipv6', now: string): void {
    const existing = this.db.get<Row>(
      'SELECT id FROM public_ip_history WHERE ip = ? AND family = ? ORDER BY last_seen_at DESC LIMIT 1',
      [ip, family],
    );
    if (existing) {
      this.db.run('UPDATE public_ip_history SET last_seen_at = ? WHERE id = ?', [now, existing.id]);
    } else {
      this.db.run('INSERT INTO public_ip_history (ip, family, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)', [ip, family, now, now]);
    }
    // Keep history bounded; old observations are not useful forever.
    this.db.run(
      'DELETE FROM public_ip_history WHERE id NOT IN (SELECT id FROM public_ip_history ORDER BY last_seen_at DESC LIMIT 100)',
    );
  }

  listPublicIpHistory(family: 'ipv4' | 'ipv6', limit = 10): PublicIpHistoryEntry[] {
    return this.db
      .all<Row>('SELECT ip, first_seen_at, last_seen_at FROM public_ip_history WHERE family = ? ORDER BY last_seen_at DESC, id DESC LIMIT ?', [family, limit])
      .map((r) => ({ ip: str(r.ip), firstSeenAt: str(r.first_seen_at), lastSeenAt: str(r.last_seen_at) }));
  }

  // ---------------------------------------------------------------- settings
  getRawSetting(key: string): string | null {
    const row = this.db.get<Row>('SELECT value FROM settings WHERE key = ?', [key]);
    return row ? str(row.value) : null;
  }

  setRawSetting(key: string, value: string): void {
    this.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
  }

  deleteRawSetting(key: string): void {
    this.db.run('DELETE FROM settings WHERE key = ?', [key]);
  }

  getSettings(): AppSettings {
    const base = (): AppSettings => ({
      ...DEFAULT_SETTINGS,
      notifications: { ...DEFAULT_SETTINGS.notifications },
      publicIpProviders: [...DEFAULT_SETTINGS.publicIpProviders],
    });
    const raw = this.getRawSetting('app');
    if (!raw) return base();
    try {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      const merged = { ...base(), ...parsed, notifications: { ...DEFAULT_SETTINGS.notifications, ...(parsed.notifications ?? {}) } };
      if (!Array.isArray(merged.publicIpProviders)) merged.publicIpProviders = [...DEFAULT_SETTINGS.publicIpProviders];
      return merged;
    } catch {
      return base();
    }
  }

  saveSettings(settings: AppSettings): void {
    const clean: AppSettings = {
      ...settings,
      notifications: Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t, Boolean(settings.notifications[t])])) as Record<NotificationType, boolean>,
      remoteEnabled: Boolean(settings.remoteEnabled),
      remotePasscode: String(settings.remotePasscode),
      remoteLockedUntil: Number(settings.remoteLockedUntil),
      remoteIp: String(settings.remoteIp ?? ''),
      remotePort: Number(settings.remotePort) || REMOTE_API_PORT,
    };
    this.setRawSetting('app', JSON.stringify(clean));
  }

  // ---------------------------------------------------------------- metrics
  insertMetric(serverId: string, sample: MetricSample): void {
    this.db.run(
      `INSERT INTO server_metrics (server_id, ts, cpu_percent, ram_mb, disk_mb, players, tps, uptime_sec) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [serverId, sample.ts, sample.cpuPercent, sample.ramMb, sample.diskMb, sample.players, sample.tps, sample.uptimeSec],
    );
  }

  listMetrics(serverId: string, sinceTs: number, limit = 5000): MetricSample[] {
    return this.db
      .all<Row>(
        'SELECT ts, cpu_percent, ram_mb, disk_mb, players, tps, uptime_sec FROM server_metrics WHERE server_id = ? AND ts >= ? ORDER BY ts ASC LIMIT ?',
        [serverId, sinceTs, limit],
      )
      .map((r) => ({
        ts: num(r.ts),
        cpuPercent: numOrNull(r.cpu_percent),
        ramMb: numOrNull(r.ram_mb),
        diskMb: numOrNull(r.disk_mb),
        players: numOrNull(r.players),
        tps: numOrNull(r.tps),
        uptimeSec: numOrNull(r.uptime_sec),
      }));
  }

  pruneMetrics(olderThanTs: number): void {
    this.db.run('DELETE FROM server_metrics WHERE ts < ?', [olderThanTs]);
  }

  trimMetricsPerServer(serverId: string, keep = 20000): void {
    this.db.run(
      `DELETE FROM server_metrics WHERE server_id = ? AND id NOT IN (SELECT id FROM server_metrics WHERE server_id = ? ORDER BY ts DESC LIMIT ?)`,
      [serverId, serverId, keep],
    );
  }
}
