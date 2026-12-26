import type { Database } from './database';

export interface Migration {
  id: number;
  name: string;
  sql: string;
}

/**
 * Schema migrations. Never edit an applied migration - add a new one.
 * All statements are additive or create new tables, so existing data is kept on upgrade.
 */
export const MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: 'core-schema',
    sql: `
CREATE TABLE IF NOT EXISTS schema_migrations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  mc_version TEXT NOT NULL,
  loader_version TEXT,
  build TEXT,
  dir TEXT NOT NULL,
  java_path TEXT NOT NULL,
  java_major INTEGER,
  memory_mb INTEGER NOT NULL,
  jvm_args TEXT NOT NULL DEFAULT '[]',
  startup_args TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '{}',
  port INTEGER NOT NULL DEFAULT 25565,
  eula_accepted INTEGER NOT NULL DEFAULT 0,
  auto_restart INTEGER NOT NULL DEFAULT 1,
  max_restarts INTEGER NOT NULL DEFAULT 3,
  restart_window_minutes INTEGER NOT NULL DEFAULT 10,
  restart_delay_seconds INTEGER NOT NULL DEFAULT 10,
  restart_every_hours INTEGER NOT NULL DEFAULT 0,
  shutdown_timeout_seconds INTEGER NOT NULL DEFAULT 30,
  auto_backup TEXT NOT NULL DEFAULT '{"enabled":false,"everyHours":24,"maxBackups":10,"directory":null}',
  profile_id TEXT,
  installed INTEGER NOT NULL DEFAULT 0,
  import_source TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_started_at TEXT,
  last_exit_code INTEGER,
  last_exit_at TEXT,
  crash_count INTEGER NOT NULL DEFAULT 0,
  restart_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS server_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  java_path TEXT,
  java_major INTEGER,
  memory_mb INTEGER,
  jvm_args TEXT,
  startup_args TEXT,
  env TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS players (
  server_id TEXT NOT NULL,
  name_key TEXT NOT NULL,
  name TEXT NOT NULL,
  uuid TEXT,
  online INTEGER NOT NULL DEFAULT 0,
  op INTEGER NOT NULL DEFAULT 0,
  op_level INTEGER,
  whitelisted INTEGER NOT NULL DEFAULT 0,
  banned INTEGER NOT NULL DEFAULT 0,
  ban_reason TEXT,
  ban_expires TEXT,
  last_seen TEXT,
  playtime_seconds INTEGER,
  source TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (server_id, name_key)
);

CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  mc_version TEXT NOT NULL,
  server_type TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backups_server ON backups(server_id, created_at);

CREATE TABLE IF NOT EXISTS mods (
  server_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  mod_id TEXT,
  mc_versions TEXT NOT NULL DEFAULT '[]',
  loaders TEXT NOT NULL DEFAULT '[]',
  description TEXT,
  authors TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  modified_at TEXT,
  compatible INTEGER,
  issues TEXT NOT NULL DEFAULT '[]',
  sha512 TEXT,
  source TEXT NOT NULL DEFAULT 'local',
  project_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (server_id, file_name)
);

CREATE TABLE IF NOT EXISTS plugins (
  server_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  api_version TEXT,
  description TEXT,
  authors TEXT NOT NULL DEFAULT '[]',
  mc_versions TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  modified_at TEXT,
  compatible INTEGER,
  issues TEXT NOT NULL DEFAULT '[]',
  sha512 TEXT,
  source TEXT NOT NULL DEFAULT 'local',
  project_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (server_id, file_name)
);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  cron TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_result TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  server_id TEXT,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  server_id TEXT,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  meta TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS server_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  cpu_percent REAL,
  ram_mb REAL,
  disk_mb REAL,
  players INTEGER,
  tps REAL,
  uptime_sec INTEGER
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  token_enc TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  last_status TEXT
);
`,
  },
  {
    id: 2,
    name: 'notifications-and-indexes',
    sql: `
ALTER TABLE notifications ADD COLUMN user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);
CREATE INDEX IF NOT EXISTS idx_metrics_server_ts ON server_metrics(server_id, ts);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_server ON scheduled_tasks(server_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id);
`,
  },
  {
    id: 3,
    name: 'external-access',
    sql: `
CREATE TABLE IF NOT EXISTS external_access (
  server_id TEXT PRIMARY KEY,
  config TEXT NOT NULL,
  tunnel_id TEXT,
  tunnel_secret_enc TEXT,
  last_test TEXT,
  tunnel_runtime TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS public_ip_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  family TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ip_history_family ON public_ip_history(family, last_seen_at);
`,
  },
];

export interface MigrationResult {
  applied: number[];
  current: number;
}

/** Applies pending migrations in order, each inside a transaction. */
export function runMigrations(db: Database): MigrationResult {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);`);
  const appliedRows = db.all<{ id: number }>('SELECT id FROM schema_migrations ORDER BY id');
  const applied = new Set(appliedRows.map((r) => Number(r.id)));
  const newlyApplied: number[] = [];
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) continue;
    db.transaction(() => {
      db.exec(migration.sql);
      db.run('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)', [
        migration.id,
        migration.name,
        new Date().toISOString(),
      ]);
    });
    newlyApplied.push(migration.id);
    applied.add(migration.id);
  }
  const current = Math.max(0, ...Array.from(applied));
  return { applied: newlyApplied, current };
}
