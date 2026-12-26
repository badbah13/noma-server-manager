/**
 * Noma Server Manager - shared domain types.
 * These types are used by the local manager (daemon), the desktop app, the CLI and the web SaaS.
 */

export type ServerType = 'vanilla' | 'fabric' | 'forge' | 'neoforge' | 'paper' | 'purpur' | 'bedrock';

export type ServerEdition = 'java' | 'bedrock';
export type ServerTransport = 'tcp' | 'udp';

export function serverEditionForType(type: ServerType): ServerEdition {
  return type === 'bedrock' ? 'bedrock' : 'java';
}

export function serverTransportForType(type: ServerType): ServerTransport {
  return type === 'bedrock' ? 'udp' : 'tcp';
}

export function isBedrockType(type: ServerType): boolean {
  return type === 'bedrock';
}

export const SERVER_TYPES: readonly ServerType[] = [
  'vanilla',
  'paper',
  'purpur',
  'fabric',
  'forge',
  'neoforge',
  'bedrock',
];

export const SERVER_TYPE_LABELS: Record<ServerType, string> = {
  vanilla: 'Vanilla',
  paper: 'Paper',
  purpur: 'Purpur',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  bedrock: 'Bedrock',
};

export function isModdedType(type: ServerType): boolean {
  return type === 'fabric' || type === 'forge' || type === 'neoforge';
}

export function isPluginType(type: ServerType): boolean {
  return type === 'paper' || type === 'purpur';
}

export type RuntimeStatus =
  | 'stopped'
  | 'starting'
  | 'online'
  | 'stopping'
  | 'crashed'
  | 'installing'
  | 'install_failed';

export interface AutoBackupConfig {
  enabled: boolean;
  /** 6, 12, 24 (daily) or 168 (weekly). */
  everyHours: number;
  maxBackups: number;
  /** null = default application backup folder. */
  directory: string | null;
}

export interface ServerRecord {
  id: string;
  name: string;
  type: ServerType;
  /** Edition derived from the server software. */
  edition?: ServerEdition;
  /** Network transport derived from the edition. */
  transport?: ServerTransport;
  mcVersion: string;
  loaderVersion: string | null;
  build: string | null;
  dir: string;
  javaPath: string;
  javaMajor: number | null;
  memoryMb: number;
  jvmArgs: string[];
  startupArgs: string[];
  env: Record<string, string>;
  port: number;
  eulaAccepted: boolean;
  autoRestart: boolean;
  maxRestarts: number;
  restartWindowMinutes: number;
  restartDelaySeconds: number;
  /** Periodic graceful restart, 0 = disabled, otherwise hours (1..24). */
  restartEveryHours: number;
  shutdownTimeoutSeconds: number;
  autoBackup: AutoBackupConfig;
  profileId: string | null;
  installed: boolean;
  createdAt: string;
  updatedAt: string;
  lastStartedAt: string | null;
  lastExitCode: number | null;
  lastExitAt: string | null;
  crashCount: number;
  restartCount: number;
  importSource: string | null;
}

export interface ServerProfile {
  id: string;
  name: string;
  description: string;
  javaPath: string | null;
  javaMajor: number | null;
  memoryMb: number | null;
  jvmArgs: string[] | null;
  startupArgs: string[] | null;
  env: Record<string, string> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CrashInfo {
  at: string;
  exitCode: number | null;
  signal: string | null;
  reason: 'out_of_memory' | 'java_crash' | 'mod_crash' | 'server_crash' | 'unknown';
  summary: string;
  details: string[];
  crashReportFile: string | null;
  logFile: string | null;
  tail: string[];
}

export interface RuntimeSnapshot {
  serverId: string;
  status: RuntimeStatus;
  pid: number | null;
  startedAt: string | null;
  stoppedAt: string | null;
  ready: boolean;
  playersOnline: string[];
  playersMax: number | null;
  tps: number | null;
  cpuPercent: number | null;
  ramMb: number | null;
  uptimeSeconds: number | null;
  restartAt: string | null;
  restartReason: string | null;
  lastError: string | null;
  crash: CrashInfo | null;
  consoleSeq: number;
  installing: boolean;
  installMessage: string | null;
}

export interface MetricSample {
  ts: number;
  cpuPercent: number | null;
  ramMb: number | null;
  diskMb: number | null;
  players: number | null;
  tps: number | null;
  uptimeSec: number | null;
}

export interface ServerSummary {
  server: ServerRecord;
  runtime: RuntimeSnapshot;
  latestBackupAt: string | null;
  updateAvailable: boolean;
  externalAccess: import('./external-access').ExternalAccessSummary;
}

export type ConsoleLevel = 'info' | 'warn' | 'error' | 'chat' | 'debug' | 'command' | 'system';

export interface ConsoleLine {
  seq: number;
  ts: number;
  level: ConsoleLevel;
  stream: 'stdout' | 'stderr' | 'system' | 'stdin';
  text: string;
  raw: string;
}

export interface PlayerEntry {
  name: string;
  uuid: string | null;
  online: boolean;
  op: boolean;
  opLevel: number | null;
  whitelisted: boolean;
  banned: boolean;
  banReason: string | null;
  banExpires: string | null;
  lastSeen: string | null;
  playtimeSeconds: number | null;
  source: 'whitelist' | 'ops' | 'ban' | 'usercache' | 'online' | 'stats';
}

export interface InventorySlot {
  index: number;
  slot: number;
  id: string;
  count: number;
  name: string | null;
}

export type PlayerAction =
  | 'whitelist-add'
  | 'whitelist-remove'
  | 'op'
  | 'deop'
  | 'ban'
  | 'unban'
  | 'kick'
  | 'teleport';

export interface BackupRecord {
  id: string;
  serverId: string;
  name: string;
  note: string;
  fileName: string;
  /** Full path of the archive (outside server dir by default). */
  filePath: string;
  sizeBytes: number;
  sha256: string;
  mcVersion: string;
  serverType: ServerType;
  createdAt: string;
}

export interface BackupRestoreResult {
  restoredBackupId: string;
  safetyBackupId: string;
  restoredAt: string;
}

export interface ModRecord {
  fileName: string;
  name: string;
  version: string;
  modId: string | null;
  mcVersions: string[];
  loaders: string[];
  description: string | null;
  authors: string[];
  enabled: boolean;
  sizeBytes: number;
  modifiedAt: string;
  compatible: boolean | null;
  issues: string[];
  sha1: string | null;
  sha512: string | null;
  source: 'modrinth' | 'local' | 'unknown';
  projectId: string | null;
}

export interface PluginRecord {
  fileName: string;
  name: string;
  version: string;
  apiVersion: string | null;
  description: string | null;
  authors: string[];
  mcVersions: string[];
  enabled: boolean;
  sizeBytes: number;
  modifiedAt: string;
  compatible: boolean | null;
  issues: string[];
  sha1: string | null;
  sha512: string | null;
  source: 'modrinth' | 'local' | 'unknown';
  projectId: string | null;
}

export interface ContentSearchResult {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl: string | null;
  downloads: number;
  author: string;
  projectType: string;
  categories: string[];
}

export interface ContentVersion {
  versionId: string;
  projectId: string;
  name: string;
  versionNumber: string;
  versionType: string;
  gameVersions: string[];
  loaders: string[];
  fileName: string;
  downloadUrl: string;
  sha1: string | null;
  sha512: string | null;
  sizeBytes: number;
  datePublished: string;
  changelog: string | null;
}

export type ScheduleTaskKind = 'restart' | 'backup' | 'command' | 'announce' | 'start' | 'stop';

export interface ScheduleTask {
  id: string;
  serverId: string;
  name: string;
  kind: ScheduleTaskKind;
  cron: string;
  payload: Record<string, unknown>;
  enabled: boolean;
  lastRunAt: string | null;
  lastResult: string | null;
  createdAt: string;
}

export interface ScheduleTaskInput {
  name: string;
  kind: ScheduleTaskKind;
  cron: string;
  payload?: Record<string, unknown>;
  enabled?: boolean;
}

export interface ScheduleTaskView extends ScheduleTask {
  nextRunAt: string | null;
  humanSchedule: string;
}

export type NotificationType =
  | 'crash'
  | 'backup'
  | 'started'
  | 'stopped'
  | 'player_join'
  | 'disk_low'
  | 'update_available'
  | 'schedule';

export const NOTIFICATION_TYPES: readonly NotificationType[] = [
  'crash',
  'backup',
  'started',
  'stopped',
  'player_join',
  'disk_low',
  'update_available',
  'schedule',
];

export const NOTIFICATION_LABELS: Record<NotificationType, string> = {
  crash: 'Server crashed',
  backup: 'Backup completed',
  started: 'Server started',
  stopped: 'Server stopped',
  player_join: 'Player joined',
  disk_low: 'Disk space low',
  update_available: 'Update available',
  schedule: 'Scheduled task finished',
};

export interface NotificationRecord {
  id: string;
  serverId: string | null;
  type: NotificationType;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
}

export interface ActivityLogRecord {
  id: string;
  serverId: string | null;
  type: string;
  message: string;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

export type AppTheme = 'dark' | 'light' | 'system' | 'midnight' | 'amoled' | 'high-contrast';
export type AnimationIntensity = 'full' | 'reduced' | 'off' | 'system';

export interface CustomThemeColors {
  background: string;
  panel: string;
  text: string;
  accent: string;
  border: string;
  success: string;
  warning: string;
  error: string;
}

export interface CustomTheme {
  id: string;
  name: string;
  colors: CustomThemeColors;
}

export interface AppSettings {
  theme: AppTheme;
  accentColor: string | null;
  animationIntensity: AnimationIntensity;
  reduceMotion: boolean;
  followSystemTheme: boolean;
  /** Font family used for the interface. */
  fontFamily: string;
  /** Font family used for the console. */
  consoleFontFamily: string;
  /** Interface text scale as a percentage (90, 100, 110, 125 or 150). */
  textScale: number;
  /** User-created themes. */
  customThemes: CustomTheme[];
  /** Id of the active user-created theme, or null. */
  activeCustomThemeId: string | null;
  /** When true, servers listed in autoStartServerIds start when the computer boots. Off by default. */
  autoStartOnBoot: boolean;
  /** Server ids to start automatically when the computer boots. */
  autoStartServerIds: string[];
  /** Whether the short first-run tour has been completed or skipped. */
  tourCompleted: boolean;
  defaultJavaPath: string | null;
  notifications: Record<NotificationType, boolean>;
  defaultBackupDirectory: string | null;
  maxUploadBytes: number;
  lanInterface: string | null;
  setupCompleted: boolean;
  lastServerId: string | null;
  diskLowThresholdMb: number;
  /** URLs that return the public IPv4 (plain text or JSON), tried in order. */
  publicIpProviders: string[];
  /** URL of a Noma connectivity probe. null = not configured, external reachability cannot be verified. */
  connectivityProbeUrl: string | null;
  /** Default relay control URL for the Noma Relay method. */
  tunnelRelayUrl: string | null;
  /** Minutes between public IP checks. */
  ipCheckIntervalMinutes: number;
  /** Remote control enabled for phone access on same LAN. */
  remoteEnabled: boolean;
  /** 6‑digit passcode set for remote access. */
  remotePasscode: string;
  /** Epoch ms until which the server is locked out after 5 failed attempts. */
  remoteLockedUntil: number;
  /** LAN IPv4 address shown in the Remote control card (detected, not edited). */
  remoteIp: string;
  /** Port of the LAN remote API that the phone app calls. */
  remotePort: number;
}

export interface DiscordSettingsView {
  configured: boolean;
  maskedUrl: string | null;
}

export interface JavaRuntime {
  path: string;
  version: string;
  major: number;
  vendor: string;
  architecture: string;
  bits: number | null;
  source: 'PATH' | 'JAVA_HOME' | 'SCAN' | 'MANUAL' | 'DOWNLOADED';
}

export type JavaCompatLevel = 'compatible' | 'not_recommended' | 'incompatible' | 'unknown';

export interface JavaCompatibility {
  requiredMajor: number | null;
  installedMajor: number | null;
  level: JavaCompatLevel;
  compatible: boolean;
  message: string;
}

export interface VersionDescriptor {
  type: ServerType;
  version: string;
  loaderVersion?: string | null;
  build?: string | null;
  channel?: string | null;
  releaseTime?: string | null;
  latest?: boolean;
}

export type ChecksumType = 'sha1' | 'sha256' | 'sha512' | 'md5' | 'none';

export interface ResolvedVersion {
  type: ServerType;
  mcVersion: string;
  loaderVersion: string | null;
  build: string | null;
  installerVersion: string | null;
  url: string;
  fileName: string;
  checksumType: ChecksumType;
  checksum: string | null;
  sizeBytes: number | null;
  javaMajor: number | null;
  installMethod: 'jar' | 'installer' | 'zip';
}

export interface InstallProgress {
  stage: 'resolve' | 'download' | 'verify' | 'install' | 'configure' | 'done';
  message: string;
  percent: number | null;
  serverId?: string;
}

export interface NomaMeta {
  schema: 1;
  type: ServerType;
  mcVersion: string;
  loaderVersion: string | null;
  build: string | null;
  installMethod: 'jar' | 'installer' | 'zip';
  jarFile: string | null;
  argsFile: string | null;
  installedAt: string;
}

export interface ImportDetection {
  path: string;
  dir: string;
  valid: boolean;
  type: ServerType | null;
  mcVersion: string | null;
  loaderVersion: string | null;
  mods: number;
  plugins: number;
  world: string | null;
  port: number;
  maxPlayers: number | null;
  eula: boolean;
  javaMajorRequired: number | null;
  jarFile: string | null;
  notes: string[];
}

export interface HealthCheck {
  id: string;
  label: string;
  level: 'ok' | 'warn' | 'error' | 'info';
  detail: string;
  hint: string | null;
}

export interface DiagnosticsReport {
  serverId: string;
  createdAt: string;
  checks: HealthCheck[];
  summary: string;
  text: string;
}

export interface UpdateCandidate {
  kind: 'server' | 'mc' | 'mod' | 'plugin';
  id: string;
  name: string;
  current: string;
  available: string;
  notes: string;
  projectId?: string | null;
  versionId?: string | null;
  fileName?: string | null;
  targetMcVersion?: string | null;
  canApply: boolean;
  applyBlockedReason?: string | null;
}

export interface UpdateCheckResult {
  checkedAt: string;
  serverSoftware: UpdateCandidate | null;
  minecraft: UpdateCandidate | null;
  mods: UpdateCandidate[];
  plugins: UpdateCandidate[];
}

export interface UpdateApplyResult {
  updated: boolean;
  message: string;
  backupId: string | null;
}

export interface NetworkInterfaceInfo {
  /** Display label, for example "Ethernet (192.168.1.25)". */
  name: string;
  /** Raw system interface name. */
  interfaceName?: string;
  address: string;
  addressWithPort: string;
  internal: boolean;
}

export interface NetworkInfo {
  port: number;
  local: string;
  localAddresses: string[];
  lan: NetworkInterfaceInfo[];
  selectedInterface: string | null;
  selectedAddress: string | null;
  publicAddress: string | null;
  portAvailable: boolean | null;
  portMessage: string;
}

export interface WorldInfo {
  name: string;
  folder: string;
  exists: boolean;
  sizeBytes: number | null;
  lastModified: string | null;
  kind: 'world' | 'nether' | 'end' | 'custom';
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes: number | null;
  modifiedAt: string | null;
}

export interface FileContent {
  path: string;
  sizeBytes: number;
  editable: boolean;
  content: string | null;
  binary: boolean;
}

export interface DirectoryListing {
  path: string;
  entries: FileEntry[];
}

export interface PropertyDefinition {
  key: string;
  label: string;
  description: string;
  type: 'string' | 'number' | 'boolean' | 'enum';
  options?: string[];
  min?: number;
  max?: number;
  group: 'basic' | 'gameplay' | 'world' | 'network' | 'advanced';
  restartRequired: boolean;
}

export interface PropertiesView {
  path: string;
  raw: string;
  values: Record<string, string>;
  unknownKeys: string[];
  definitions: PropertyDefinition[];
}

export interface JsonConfigFile {
  file: 'whitelist.json' | 'ops.json' | 'banned-players.json' | 'banned-ips.json';
  exists: boolean;
  content: string;
}

export interface SystemInfo {
  platform: NodeJS.Platform;
  arch: string;
  osRelease: string;
  totalMemoryMb: number;
  freeMemoryMb: number;
  cpuCount: number;
  cpuModel: string;
  dataDir: string;
  appVersion: string;
  isPackaged: boolean;
  safeMaxMemoryMb: number;
}

export interface SetupState {
  setupCompleted: boolean;
  serverCount: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    hint?: string | null;
    details?: string | null;
  };
}

export type NomaEvent =
  | { type: 'server:status'; data: RuntimeSnapshot }
  | { type: 'server:console'; data: { serverId: string; line: ConsoleLine } }
  | { type: 'server:console-cleared'; data: { serverId: string } }
  | { type: 'server:install'; data: { serverId: string } & InstallProgress }
  | { type: 'server:players'; data: { serverId: string } }
  | { type: 'notification'; data: NotificationRecord }
  | { type: 'activity'; data: ActivityLogRecord }
  | { type: 'backups'; data: { serverId: string } }
  | { type: 'mods'; data: { serverId: string } }
  | { type: 'plugins'; data: { serverId: string } }
  | { type: 'schedules'; data: { serverId: string | null } }
  | { type: 'settings'; data: AppSettings }
  | { type: 'external'; data: { serverId: string; reason: string } }
  | { type: 'servers'; data: { reason: string } }
  | { type: 'download'; data: { kind: 'runtime' | 'server'; label: string; percent: number | null; message: string } }
  | { type: 'daemon:reconnected'; data: { reason: string } };

export interface RuntimeInstallResult {
  runtime: JavaRuntime;
  installed: boolean;
  message: string;
}

export interface ServerCreateInput {
  name: string;
  type: ServerType;
  mcVersion: string;
  dir: string;
  javaPath: string;
  memoryMb: number;
  port: number;
  eulaAccepted: boolean;
  loaderVersion?: string | null;
  build?: string | null;
  jvmArgs?: string[];
  startupArgs?: string[];
  env?: Record<string, string>;
  autoRestart?: boolean;
  shutdownTimeoutSeconds?: number;
  acceptEulaAtInstall?: boolean;
}

export interface ServerUpdateInput {
  name?: string;
  javaPath?: string;
  memoryMb?: number;
  jvmArgs?: string[];
  startupArgs?: string[];
  env?: Record<string, string>;
  port?: number;
  autoRestart?: boolean;
  maxRestarts?: number;
  restartWindowMinutes?: number;
  restartDelaySeconds?: number;
  restartEveryHours?: number;
  shutdownTimeoutSeconds?: number;
  autoBackup?: AutoBackupConfig;
  eulaAccepted?: boolean;
  profileId?: string | null;
}

export interface ProfileInput {
  name: string;
  description?: string;
  javaPath?: string | null;
  javaMajor?: number | null;
  memoryMb?: number | null;
  jvmArgs?: string[] | null;
  startupArgs?: string[] | null;
  env?: Record<string, string> | null;
}

export interface ImportInput {
  path: string;
  name?: string;
  javaPath?: string;
  memoryMb?: number;
  copyTo?: string | null;
}
