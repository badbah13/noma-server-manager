#!/usr/bin/env node
/**
 * Noma Server Manager CLI.
 * Every command talks to the same local daemon (HTTP API) that the desktop app uses,
 * so there is exactly one implementation of all server-management logic.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import {
  NomaClient,
  ensureDaemon,
  readDaemonInfo,
  pingDaemon,
  runDaemon,
  resolveDataDir,
  startTunnelRelay,
  startProbeServer,
  type DaemonInfo,
} from '@noma/server-manager';
import {
  NomaError,
  formatBytes,
  formatDuration,
  toNomaError,
  type PlayerEntry,
  type RuntimeSnapshot,
  type ScheduleTaskView,
  type ServerSummary,
} from '@noma/shared';

const APP_VERSION = '1.0.5';

// ------------------------------------------------------------------ argument parsing

const BOOLEAN_FLAGS = new Set([
  'json', 'force', 'confirm', 'delete-files', 'accept-eula', 'accept', 'follow', 'insecure', 'no-install', 'inspect', 'help', 'all', 'enabled', 'disabled', 'quiet', 'auto-restart', 'allow-private-targets',
]);

interface Args {
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const name = a.slice(2);
      const next = argv[i + 1];
      if (BOOLEAN_FLAGS.has(name) || next === undefined || next.startsWith('--')) {
        flags[name] = true;
      } else {
        flags[name] = next;
        i++;
      }
    } else if (a.startsWith('-') && a.length === 2) {
      const name = a.slice(1);
      const map: Record<string, string> = { j: 'json', f: 'follow', h: 'help', v: 'version', y: 'confirm' };
      flags[map[name] ?? name] = true;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function flagStr(args: Args, name: string): string | undefined {
  const v = args.flags[name];
  return typeof v === 'string' ? v : undefined;
}

function flagBool(args: Args, name: string): boolean {
  return args.flags[name] === true || args.flags[name] === 'true';
}

// ------------------------------------------------------------------ output helpers

function print(line = ''): void {
  process.stdout.write(`${line}\n`);
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function table(headers: string[], rows: Array<Array<string | number | null | undefined>>): void {
  const clean = rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c))));
  const widths = headers.map((h, i) => Math.max(h.length, ...clean.map((r) => (r[i] ?? '').length), 1));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd();
  print(line(headers));
  print(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const row of clean) print(line(row));
}

function statusDot(status: string): string {
  if (status === 'online') return '● ONLINE';
  if (status === 'starting') return '◌ STARTING';
  if (status === 'stopping') return '◌ STOPPING';
  if (status === 'crashed') return '✗ CRASHED';
  if (status === 'installing') return '… INSTALLING';
  if (status === 'install_failed') return '✗ INSTALL FAILED';
  return '○ OFFLINE';
}

function runtimeLine(rt: RuntimeSnapshot): string {
  return [
    `Status: ${statusDot(rt.status)}${rt.pid ? ` (PID ${rt.pid})` : ''}`,
    `Players: ${rt.playersOnline.length}${rt.playersMax ? `/${rt.playersMax}` : ''}${rt.playersOnline.length ? ` (${rt.playersOnline.join(', ')})` : ''}`,
    `TPS: ${rt.tps === null ? 'not available' : rt.tps.toFixed(1)}`,
    `RAM: ${rt.ramMb === null ? 'n/a' : `${rt.ramMb} MB`}  CPU: ${rt.cpuPercent === null ? 'n/a' : `${rt.cpuPercent.toFixed(1)}%`}`,
    `Uptime: ${formatDuration(rt.uptimeSeconds)}`,
    rt.lastError ? `Problem: ${rt.lastError}` : null,
    rt.crash ? `Last crash: ${rt.crash.summary}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

// ------------------------------------------------------------------ daemon / client helpers

function globalDataDir(args: Args): string {
  const fromFlag = flagStr(args, 'data-dir');
  if (fromFlag) process.env.NOMA_DATA_DIR = path.resolve(fromFlag);
  return resolveDataDir();
}

function bundledWasmPath(): string | undefined {
  if (process.env.NOMA_SQL_WASM) return process.env.NOMA_SQL_WASM;
  const candidates = [
    path.join(__dirname, 'sql-wasm.wasm'),
    path.join(path.dirname(process.argv[1] ?? ''), 'sql-wasm.wasm'),
    path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'),
  ];
  return candidates.find((c) => fs.existsSync(c));
}

/** Starts (or reuses) the local daemon and returns a client for it. */
async function connect(args: Args, opts: { quiet?: boolean } = {}): Promise<{ client: NomaClient; info: DaemonInfo; dataDir: string }> {
  const dataDir = globalDataDir(args);
  const wasmPath = bundledWasmPath();
  const entry = process.argv[1] ?? __filename;
  const result = await ensureDaemon({
    dataDir,
    wasmPath,
    spawn: {
      command: process.execPath,
      args: [entry, 'daemon', 'run', '--quiet'],
      env: { ...(wasmPath ? { NOMA_SQL_WASM: wasmPath } : {}) },
    },
  });
  if (result.spawned && !opts.quiet && !flagBool(args, 'quiet')) {
    // Only mention it on stderr so JSON output on stdout stays clean.
    process.stderr.write('Started the local Noma service.\n');
  }
  return { client: new NomaClient({ baseUrl: result.info.url, token: result.info.token }), info: result.info, dataDir };
}

function need(args: Args, index: number, what: string): string {
  const v = args.positional[index];
  if (!v) throw new NomaError('INVALID_INPUT', `Missing ${what}.`, { hint: helpHint });
  return v;
}

const helpHint = 'Run "noma help" to see all commands.';

function parseKeyValues(pairs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pairs) {
    const eq = p.indexOf('=');
    if (eq <= 0) throw new NomaError('INVALID_INPUT', `Expected key=value but got "${p}".`);
    out[p.slice(0, eq)] = p.slice(eq + 1);
  }
  return out;
}

// ------------------------------------------------------------------ help

const HELP = `Noma Server Manager CLI ${APP_VERSION}

Usage: noma <group> <command> [options]

Servers
  noma server list                                   List all servers
  noma server create --name <name> --type <paper|purpur|vanilla|fabric|forge|neoforge>
                     --version <mc> [--java <path>] [--memory <MB>] [--port <port>]
                     [--dir <folder>] [--accept-eula] [--no-install]
  noma server install <id>                           Download and install the server software
  noma server import <folder> [--name <name>] [--java <path>] [--memory <MB>]
  noma server inspect <folder>                       Detect server software without importing
  noma server start|stop|restart <id> [--force]
  noma server status <id>
  noma server delete <id> --confirm [--delete-files]
  noma server console <id> [--lines 200] [--follow]  Show the console, optionally live + interactive
  noma server command <id> <command...>              Send a Minecraft console command

Players, configuration, backups
  noma server players <id>                           List players (online, whitelist, OP, bans)
  noma server player <id> <whitelist-add|whitelist-remove|op|deop|ban|unban|kick|teleport> <name> [extra]
  noma server config <id> [key=value ...]            Show or change server.properties values
  noma server raw <id> <file> [--set <text|@file>]   Read or write whitelist.json, ops.json, banned-*.json, eula.txt
  noma server backup <id> [--name <name>]            Create a backup now
  noma server backups <id>                           List backups
  noma server restore <id> <backupId> --confirm      Restore a backup (creates a safety backup first)
  noma server backup-delete <id> <backupId>
  noma server backup-download <id> <backupId> <file>

Schedules, mods, plugins, monitoring
  noma server schedule <id> list
  noma server schedule <id> add --name <name> --kind <backup|restart|command|announce|start|stop>
                              --cron "<0 4 * * *>" [--command <cmd>] [--message <text>]
  noma server schedule <id> remove <taskId> | run <taskId>
  noma server mods <id>                              List installed mods
  noma server mods <id> search <query> | install <versionId> | toggle <file> on|off | remove <file> | updates
  noma server plugins <id> ...                       Same commands for plugins
  noma server health <id> | diagnostics <id> | network <id> | worlds <id>
  noma server update <id>                            Check for software/mod/plugin updates
  noma server profile <id> apply <profileId> | list

Daemon, Java, agents
  noma daemon start | status | stop | run
  noma java list | noma java install <major>
  noma agent token                                   Create a random agent token
  noma agent serve --port 7443 --host 0.0.0.0 --token <token>
                   [--tls-cert <pem> --tls-key <pem>] [--insecure]

External access services (self-hosted, optional)
  noma relay serve --public-advertise-host relay.example.com [--control-port 7444]
                   [--control-host 0.0.0.0] [--public-host 0.0.0.0] [--port-range 30000-30099]
                   [--state-file <json>]                 Noma Relay for the Tunnel and Noma Relay modes
  noma probe serve [--host 0.0.0.0] [--port 7435] [--timeout-ms 5000]
                   [--allow-private-targets]              Connectivity probe (use TLS in front of it)
  Relay and probe traffic is raw TCP or HTTP only and never touches the management API.

Global options
  --data-dir <folder>   Use another data folder (default: NOMA_DATA_DIR or the app data folder)
  --json                Print machine-readable JSON
  --quiet               Hide informational messages
  -h, --help            Show this help
`;

// ------------------------------------------------------------------ commands

async function cmdDaemon(args: Args): Promise<void> {
  const sub = args.positional[1] ?? 'status';
  if (sub === 'run') {
    const dataDir = globalDataDir(args);
    const host = flagStr(args, 'host') ?? '127.0.0.1';
    const port = Number(flagStr(args, 'port') ?? 0);
    const info = await runDaemon({
      dataDir,
      host,
      port,
      wasmPath: bundledWasmPath(),
      appVersion: APP_VERSION,
      writeDaemonInfo: true,
      onReady: (ready) => {
        if (!flagBool(args, 'quiet')) process.stderr.write(`Noma service listening on ${ready.url} (PID ${ready.pid}). Press Ctrl+C to stop.\n`);
      },
    });
    await new Promise<void>((resolve) => {
      const stop = () => {
        void info.close().finally(resolve);
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return;
  }
  const dataDir = globalDataDir(args);
  if (sub === 'start') {
    const { info } = await connect(args, { quiet: false });
    if (flagBool(args, 'json')) printJson({ url: info.url, pid: info.pid, dataDir: info.dataDir });
    else print(`Noma service is running at ${info.url} (PID ${info.pid}).`);
    return;
  }
  if (sub === 'status') {
    const info = readDaemonInfo(dataDir);
    const alive = info ? await pingDaemon(info) : false;
    if (flagBool(args, 'json')) {
      printJson({ running: alive, daemon: info ? { pid: info.pid, url: info.url, port: info.port, startedAt: info.startedAt, dataDir: info.dataDir } : null });
      return;
    }
    if (info && alive) print(`Noma service is running at ${info.url} (PID ${info.pid}, data: ${info.dataDir}).`);
    else print('Noma service is not running.');
    return;
  }
  if (sub === 'stop') {
    const info = readDaemonInfo(dataDir);
    if (!info || !(await pingDaemon(info))) {
      print('Noma service is not running.');
      return;
    }
    const client = new NomaClient({ baseUrl: info.url, token: info.token });
    await client.post('/api/daemon/shutdown', {});
    print('Noma service is shutting down.');
    return;
  }
  throw new NomaError('INVALID_INPUT', `Unknown daemon command "${sub}".`, { hint: helpHint });
}

async function cmdRelay(args: Args): Promise<void> {
  const sub = args.positional[1] ?? 'serve';
  if (sub !== 'serve') throw new NomaError('INVALID_INPUT', `Unknown relay command "${sub}".`, { hint: helpHint });
  const controlPort = Number(flagStr(args, 'control-port') ?? 7444);
  const controlHost = flagStr(args, 'control-host') ?? '0.0.0.0';
  const publicHost = flagStr(args, 'public-host') ?? '0.0.0.0';
  const advertiseHost = flagStr(args, 'public-advertise-host');
  if (!advertiseHost) {
    throw new NomaError('INVALID_INPUT', 'Set --public-advertise-host: the relay cannot advertise a wildcard bind address to agents.', {
      hint: 'Example: noma relay serve --public-advertise-host relay.example.com',
    });
  }
  const rangeText = flagStr(args, 'port-range') ?? '30000-30099';
  const rangeMatch = /^(\d+)-(\d+)$/.exec(rangeText);
  if (!rangeMatch) throw new NomaError('INVALID_INPUT', 'The port range must look like 30000-30099.', { hint: helpHint });
  const portRange: [number, number] = [Number(rangeMatch[1]), Number(rangeMatch[2])];
  const stateFile = flagStr(args, 'state-file') ?? path.join(globalDataDir(args), 'relay-state.json');
  const relay = await startTunnelRelay({
    controlHost,
    controlPort,
    publicHost,
    publicAdvertiseHost: advertiseHost,
    portRange,
    stateFile,
    log: (m) => process.stderr.write(`[relay] ${m}\n`),
  });
  print(`Noma relay is running. Agents connect to ${controlHost === '0.0.0.0' || controlHost === '::' ? advertiseHost : controlHost}:${relay.controlPort}. Tunnel ports: ${advertiseHost}:${relay.portRange[0]}-${relay.portRange[1]}. Registrations: ${stateFile}. Press Ctrl+C to stop.`);
  await new Promise<void>((resolve) => {
    const stop = () => {
      void relay.close().finally(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}

async function cmdProbe(args: Args): Promise<void> {
  const sub = args.positional[1] ?? 'serve';
  if (sub !== 'serve') throw new NomaError('INVALID_INPUT', `Unknown probe command "${sub}".`, { hint: helpHint });
  const host = flagStr(args, 'host') ?? '0.0.0.0';
  const port = Number(flagStr(args, 'port') ?? 7435);
  const allowPrivateTargets = flagBool(args, 'allow-private-targets');
  if (allowPrivateTargets) {
    process.stderr.write('Warning: private targets are allowed. Use this only on a private test network, never on a public probe.\n');
  }
  const probe = await startProbeServer({
    host,
    port,
    allowPrivateTargets,
    timeoutMs: Number(flagStr(args, 'timeout-ms') ?? 5000),
    log: (m) => process.stderr.write(`[probe] ${m}\n`),
  });
  print(`Noma connectivity probe is listening on ${host}:${probe.port}. Health: http://<this-host>:${probe.port}/health. Set http://<this-host>:${probe.port} as the connectivity probe address under External access. Press Ctrl+C to stop.`);
  await new Promise<void>((resolve) => {
    const stop = () => {
      void probe.close().finally(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}

async function cmdJava(args: Args): Promise<void> {
  const sub = args.positional[1] ?? 'list';
  const { client } = await connect(args);
  if (sub === 'list') {
    const data = await client.get<{ runtimes: import('@noma/shared').JavaRuntime[]; system: import('@noma/shared').SystemInfo }>('/api/java');
    if (flagBool(args, 'json')) return printJson(data);
    if (data.runtimes.length === 0) {
      print('No Java runtime was found. Install Java with "noma java install <major>" or select one in the app.');
      return;
    }
    table(
      ['Java', 'Version', 'Architecture', 'Vendor', 'Path'],
      data.runtimes.map((r) => [r.major, r.version, r.architecture, r.vendor, r.path]),
    );
    print('');
    print(`System: ${formatBytes(data.system.totalMemoryMb * 1024 * 1024)} RAM, ${data.system.cpuCount} CPU threads`);
    return;
  }
  if (sub === 'install') {
    const major = Number(need(args, 2, 'Java major version (for example 21)'));
    if (!Number.isInteger(major)) throw new NomaError('INVALID_INPUT', 'The Java major version must be a whole number, for example 21.');
    print(`Downloading Eclipse Temurin Java ${major}...`);
    const result = await client.post<{ runtime: import('@noma/shared').JavaRuntime }>('/api/java/install', { major }, { timeoutMs: 15 * 60_000 });
    if (flagBool(args, 'json')) return printJson(result);
    print(`Installed Java ${result.runtime.major}: ${result.runtime.path}`);
    return;
  }
  throw new NomaError('INVALID_INPUT', `Unknown java command "${sub}".`, { hint: helpHint });
}

async function cmdAgent(args: Args): Promise<void> {
  const sub = args.positional[1] ?? 'serve';
  if (sub === 'token') {
    const token = randomBytes(32).toString('hex');
    if (flagBool(args, 'json')) return printJson({ token });
    print(token);
    print('');
    print('Keep this token safe. Use it with: noma agent serve --token <token> --port 7443');
    return;
  }
  if (sub === 'serve') {
    const token = flagStr(args, 'token') ?? process.env.NOMA_AGENT_TOKEN;
    if (!token || token.length < 16) {
      throw new NomaError('INVALID_INPUT', 'An agent token is required (16+ characters).', {
        hint: 'Create one with "noma agent token" and pass it with --token <token>.',
      });
    }
    const host = flagStr(args, 'host') ?? '0.0.0.0';
    const port = Number(flagStr(args, 'port') ?? 7443);
    const tlsCert = flagStr(args, 'tls-cert');
    const tlsKey = flagStr(args, 'tls-key');
    let tls: { cert: string; key: string } | undefined;
    if (tlsCert || tlsKey) {
      if (!tlsCert || !tlsKey) throw new NomaError('INVALID_INPUT', 'Both --tls-cert and --tls-key are needed for HTTPS.');
      tls = { cert: await fsp.readFile(tlsCert, 'utf8'), key: await fsp.readFile(tlsKey, 'utf8') };
    }
    const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    if (!loopback && !tls && !flagBool(args, 'insecure')) {
      throw new NomaError('INVALID_INPUT', 'Refusing to expose the agent without HTTPS on a non-local address.', {
        hint: 'Add --tls-cert and --tls-key (for example from Let\'s Encrypt or a reverse proxy), or put the agent behind a VPN/SSH tunnel and pass --insecure.',
      });
    }
    const dataDir = globalDataDir(args);
    const info = await runDaemon({
      dataDir,
      host,
      port,
      token,
      tls,
      isAgent: true,
      wasmPath: bundledWasmPath(),
      appVersion: APP_VERSION,
      writeDaemonInfo: false,
      onReady: (ready) => {
        process.stderr.write(`Noma agent listening on ${ready.url}${tls ? ' (HTTPS)' : ''}. Server data folder: ${dataDir}\n`);
        if (!tls) process.stderr.write('Warning: plain HTTP. Use only on a trusted LAN, VPN or SSH tunnel.\n');
      },
    });
    await new Promise<void>((resolve) => {
      const stop = () => {
        void info.close().finally(resolve);
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return;
  }
  throw new NomaError('INVALID_INPUT', `Unknown agent command "${sub}".`, { hint: helpHint });
}

async function printServers(list: ServerSummary[]): Promise<void> {
  if (list.length === 0) {
    print('No servers yet. Create one with: noma server create --name "My SMP" --type paper --version 1.21.11');
    return;
  }
  for (const s of list) {
    print(`${statusDot(s.runtime.status)}  ${s.server.name}  [${s.server.id}]`);
    print(`   ${s.server.type} ${s.server.mcVersion}${s.server.loaderVersion ? ` (${s.server.loaderVersion})` : ''}  •  port ${s.server.port}  •  ${s.server.memoryMb} MB  •  players ${s.runtime.playersOnline.length}${s.runtime.playersMax ? `/${s.runtime.playersMax}` : ''}`);
    print(`   Folder: ${s.server.dir}`);
    if (s.runtime.lastError) print(`   Problem: ${s.runtime.lastError}`);
    if (s.latestBackupAt) print(`   Last backup: ${new Date(s.latestBackupAt).toLocaleString()}`);
    print('');
  }
}

async function cmdServer(args: Args): Promise<void> {
  const sub = args.positional[1];
  const json = flagBool(args, 'json');
  if (!sub || sub === 'list') {
    const { client } = await connect(args);
    const data = await client.listServers();
    if (json) return printJson(data);
    return printServers(data.servers);
  }
  if (sub === 'create') {
    const name = flagStr(args, 'name');
    if (!name) throw new NomaError('INVALID_INPUT', 'A server name is required: --name "My SMP"');
    const { client } = await connect(args);
    const input: Record<string, unknown> = {
      name,
      type: flagStr(args, 'type') ?? 'paper',
      mcVersion: flagStr(args, 'version') ?? flagStr(args, 'mc-version'),
      javaPath: flagStr(args, 'java'),
      memoryMb: flagStr(args, 'memory') ? Number(flagStr(args, 'memory')) : undefined,
      port: flagStr(args, 'port') ? Number(flagStr(args, 'port')) : undefined,
      dir: flagStr(args, 'dir'),
      eulaAccepted: flagBool(args, 'accept-eula'),
      autoRestart: flagBool(args, 'auto-restart'),
      loaderVersion: flagStr(args, 'loader'),
    };
    if (!input.javaPath) {
      const java = await client.get<{ runtimes: import('@noma/shared').JavaRuntime[] }>('/api/java');
      if (java.runtimes.length === 0) {
        throw new NomaError('JAVA_NOT_FOUND', 'No Java runtime was found on this computer.', {
          hint: 'Install one with "noma java list" to see options, or "noma java install 21".',
        });
      }
      input.javaPath = java.runtimes[0]!.path;
    }
    if (!input.mcVersion) throw new NomaError('INVALID_INPUT', 'A Minecraft version is required: --version 1.21.11');
    const created = await client.createServer(input as never);
    if (!flagBool(args, 'no-install')) {
      process.stderr.write(`Installing ${created.server.type} ${created.server.mcVersion}... (this can take a few minutes)\n`);
      const installed = await client.installServer(created.server.id);
      if (json) return printJson({ server: installed.server, runtime: installed.runtime });
      print(`Created and installed "${installed.server.name}" [${installed.server.id}] in ${installed.server.dir}.`);
    } else {
      if (json) return printJson(created);
      print(`Created "${created.server.name}" [${created.server.id}]. Install it with: noma server install ${created.server.id}`);
    }
    if (!flagBool(args, 'accept-eula')) {
      print('Note: the Minecraft EULA is not accepted yet. Accept it with: noma server eula ' + created.server.id + ' --accept');
    }
    return;
  }
  if (sub === 'inspect') {
    const dir = need(args, 2, 'folder to inspect');
    const { client } = await connect(args);
    const det = await client.post<import('@noma/shared').ImportDetection>('/api/import/inspect', { path: path.resolve(dir) });
    if (json) return printJson(det);
    print('Detected Server');
    print('');
    print(`Type: ${det.type ?? 'unknown'}`);
    print(`Minecraft: ${det.mcVersion ?? 'unknown'}`);
    if (det.loaderVersion) print(`Loader: ${det.loaderVersion}`);
    print(`Mods: ${det.mods}`);
    print(`Plugins: ${det.plugins}`);
    print(`World: ${det.world ?? 'none found'}`);
    print(`Java: ${det.javaMajorRequired ?? 'unknown'}`);
    print(`Port: ${det.port}  •  EULA accepted: ${det.eula ? 'yes' : 'no'}  •  Valid: ${det.valid ? 'yes' : 'no'}`);
    for (const n of det.notes) print(`- ${n}`);
    return;
  }
  if (sub === 'import') {
    const dir = need(args, 2, 'folder to import');
    const { client } = await connect(args);
    const input: Record<string, unknown> = {
      path: path.resolve(dir),
      name: flagStr(args, 'name'),
      javaPath: flagStr(args, 'java'),
      memoryMb: flagStr(args, 'memory') ? Number(flagStr(args, 'memory')) : undefined,
      copyTo: flagStr(args, 'copy-to') ?? null,
    };
    if (!input.javaPath) {
      const java = await client.get<{ runtimes: import('@noma/shared').JavaRuntime[] }>('/api/java');
      input.javaPath = java.runtimes[0]?.path;
    }
    const result = await client.post<{ server: import('@noma/shared').ServerRecord }>('/api/import', input);
    if (json) return printJson(result);
    print(`Imported "${result.server.name}" [${result.server.id}] (${result.server.type} ${result.server.mcVersion}).`);
    return;
  }
  const id = need(args, 2, 'server id');
  const { client } = await connect(args);

  if (sub === 'install') {
    process.stderr.write('Installing server software...\n');
    const res = await client.installServer(id);
    if (json) return printJson(res);
    print(`Installed ${res.server.type} ${res.server.mcVersion} in ${res.server.dir}.`);
    return;
  }
  if (sub === 'start') {
    const res = await client.startServer(id);
    if (json) return printJson(res);
    print(`Starting server...\n${runtimeLine(res.runtime)}`);
    return;
  }
  if (sub === 'stop') {
    const res = await client.stopServer(id, flagBool(args, 'force'));
    if (json) return printJson(res);
    print(`Server stopped.\n${runtimeLine(res.runtime)}`);
    return;
  }
  if (sub === 'restart') {
    const res = await client.restartServer(id);
    if (json) return printJson(res);
    print(`Server restarted.\n${runtimeLine(res.runtime)}`);
    return;
  }
  if (sub === 'status') {
    const res = await client.get<{ server: import('@noma/shared').ServerRecord; runtime: RuntimeSnapshot }>(`/api/servers/${encodeURIComponent(id)}/status`);
    if (json) return printJson(res);
    print(`${res.server.name} [${res.server.id}] — ${res.server.type} ${res.server.mcVersion}`);
    print(runtimeLine(res.runtime));
    return;
  }
  if (sub === 'delete') {
    if (!flagBool(args, 'confirm')) throw new NomaError('INVALID_INPUT', 'Deleting a server needs --confirm.', { hint: 'Add --delete-files to also delete the server folder.' });
    const qs = new URLSearchParams({ confirm: 'true', deleteFiles: flagBool(args, 'delete-files') ? 'true' : 'false' });
    const res = await client.del<{ deleted: boolean; filesDeleted: boolean }>(`/api/servers/${encodeURIComponent(id)}?${qs.toString()}`);
    if (json) return printJson(res);
    print(`Server deleted${res.filesDeleted ? ' (including its files)' : ''}.`);
    return;
  }
  if (sub === 'eula') {
    const accept = flagBool(args, 'accept') || flagBool(args, 'yes') || flagStr(args, 'accept') === 'true';
    const res = await client.post<{ server: import('@noma/shared').ServerRecord }>(`/api/servers/${encodeURIComponent(id)}/eula`, { accepted: accept });
    if (json) return printJson(res);
    print(accept ? 'Minecraft EULA accepted.' : 'Minecraft EULA declined.');
    return;
  }
  if (sub === 'command') {
    const command = args.positional.slice(3).join(' ');
    if (!command) throw new NomaError('INVALID_INPUT', 'Write the Minecraft command to send.');
    const res = await client.post<{ sent: boolean; command: string }>(`/api/servers/${encodeURIComponent(id)}/commands`, { command });
    if (json) return printJson(res);
    print(`Sent: ${res.command}`);
    return;
  }
  if (sub === 'console') {
    const lines = Number(flagStr(args, 'lines') ?? 200);
    const initial = await client.getConsole(id, undefined, lines);
    for (const l of initial.lines) print(`[${new Date(l.ts).toLocaleTimeString()}] ${l.text}`);
    if (!flagBool(args, 'follow')) return;
    const controller = new AbortController();
    const subscription = client.subscribeEvents(
      {
        onEvent: (event) => {
          if (event.type === 'server:console') {
            const data = event.data as { line?: { ts: number; text: string } };
            if (data.line) print(`[${new Date(data.line.ts).toLocaleTimeString()}] ${data.line.text}`);
          }
        },
      },
      controller.signal,
    );
    const status = await client.get<{ runtime: RuntimeSnapshot }>(`/api/servers/${encodeURIComponent(id)}/status`);
    if (status.runtime.status !== 'online' && status.runtime.status !== 'starting') {
      print('');
      print('The server is not running. You can still type a command once it is online. Press Ctrl+C to exit.');
    } else {
      print('');
      print('Type a Minecraft command and press Enter. Press Ctrl+C to leave the console (the server keeps running).');
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
    rl.prompt();
    rl.on('line', (line) => {
      const cmd = line.trim();
      if (cmd) {
        client
          .post(`/api/servers/${encodeURIComponent(id)}/commands`, { command: cmd })
          .catch((e: unknown) => print(`Error: ${toNomaError(e).message}`))
          .finally(() => rl.prompt());
      } else rl.prompt();
    });
    await new Promise<void>((resolve) => rl.on('close', resolve));
    controller.abort();
    await subscription;
    return;
  }
  if (sub === 'players') {
    const res = await client.get<{ players: PlayerEntry[]; online: string[] }>(`/api/servers/${encodeURIComponent(id)}/players`);
    if (json) return printJson(res);
    if (res.players.length === 0) return print('No players found yet. Players appear after they join or are added to the whitelist/ops list.');
    table(
      ['Player', 'Status', 'OP', 'Whitelist', 'Banned', 'Playtime', 'Last seen'],
      res.players.map((p) => [
        p.name,
        p.online ? 'online' : 'offline',
        p.op ? `yes (${p.opLevel ?? 4})` : 'no',
        p.whitelisted ? 'yes' : 'no',
        p.banned ? `yes${p.banReason ? `: ${p.banReason}` : ''}` : 'no',
        p.playtimeSeconds === null ? 'n/a' : formatDuration(Math.floor(p.playtimeSeconds / 60)),
        p.lastSeen ? new Date(p.lastSeen).toLocaleString() : 'n/a',
      ]),
    );
    return;
  }
  if (sub === 'player') {
    const action = need(args, 3, 'player action');
    const name = need(args, 4, 'player name');
    const extra = args.positional[5];
    const body: Record<string, string> = { name };
    if (flagStr(args, 'reason')) body.reason = flagStr(args, 'reason')!;
    if (action === 'teleport') body.destination = extra ?? '';
    const res = await client.post<{ sent: boolean; command: string; message: string }>(`/api/servers/${encodeURIComponent(id)}/players/${encodeURIComponent(action)}`, body);
    if (json) return printJson(res);
    print(res.message);
    return;
  }
  if (sub === 'config') {
    if (args.positional.length <= 3) {
      const view = await client.get<import('@noma/shared').PropertiesView & { eulaAccepted: boolean }>(`/api/servers/${encodeURIComponent(id)}/config/properties`);
      if (json) return printJson(view);
      const changed = view.definitions.filter((d) => view.values[d.key] !== undefined);
      table(['Property', 'Value', 'Restart needed'], changed.map((d) => [d.key, String(view.values[d.key]), d.restartRequired ? 'yes' : 'no']));
      if (view.unknownKeys.length) print(`\nCustom properties kept in the file: ${view.unknownKeys.join(', ')}`);
      print(`EULA accepted: ${view.eulaAccepted ? 'yes' : 'no'}`);
      return;
    }
    const changes = parseKeyValues(args.positional.slice(3));
    const res = await client.put<{ view: import('@noma/shared').PropertiesView; restartRequired: boolean; message: string }>(`/api/servers/${encodeURIComponent(id)}/config/properties`, { changes });
    if (json) return printJson(res);
    print(res.message);
    return;
  }
  if (sub === 'raw') {
    const file = need(args, 3, 'config file name');
    const set = flagStr(args, 'set');
    if (set === undefined) {
      const res = await client.get<{ file: string; exists: boolean; content: string }>(`/api/servers/${encodeURIComponent(id)}/config/file?file=${encodeURIComponent(file)}`);
      if (json) return printJson(res);
      return print(res.exists ? res.content : `(${file} does not exist yet)`);
    }
    const content = set.startsWith('@') ? await fsp.readFile(set.slice(1), 'utf8') : set;
    const res = await client.put<{ saved: boolean; message: string }>(`/api/servers/${encodeURIComponent(id)}/config/file`, { file, content });
    if (json) return printJson(res);
    print(res.message);
    return;
  }
  if (sub === 'backup') {
    print('Creating backup...');
    const res = await client.post<{ backup: import('@noma/shared').BackupRecord }>(`/api/servers/${encodeURIComponent(id)}/backups`, { name: flagStr(args, 'name'), note: flagStr(args, 'note') }, { timeoutMs: 30 * 60_000 });
    if (json) return printJson(res);
    print(`Backup "${res.backup.name}" created: ${res.backup.fileName} (${formatBytes(res.backup.sizeBytes)})`);
    return;
  }
  if (sub === 'backups') {
    const res = await client.get<{ backups: import('@noma/shared').BackupRecord[] }>(`/api/servers/${encodeURIComponent(id)}/backups`);
    if (json) return printJson(res);
    if (res.backups.length === 0) return print('No backups yet. Create one with: noma server backup ' + id);
    table(
      ['ID', 'Name', 'Created', 'Size', 'Version', 'Type'],
      res.backups.map((b) => [b.id, b.name, new Date(b.createdAt).toLocaleString(), formatBytes(b.sizeBytes), b.mcVersion, b.serverType]),
    );
    return;
  }
  if (sub === 'restore') {
    const backupId = need(args, 3, 'backup id');
    if (!flagBool(args, 'confirm')) throw new NomaError('INVALID_INPUT', 'Restoring a backup needs --confirm.', { hint: 'A safety backup of the current world is always created first.' });
    const res = await client.post<{ restoredBackupId: string; safetyBackupId: string; restoredAt: string }>(`/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}/restore`, { confirm: true }, { timeoutMs: 30 * 60_000 });
    if (json) return printJson(res);
    print(`Backup restored. A safety backup of the previous state was saved as ${res.safetyBackupId}.`);
    return;
  }
  if (sub === 'backup-delete') {
    const backupId = need(args, 3, 'backup id');
    const res = await client.del(`/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}`);
    return json ? printJson(res) : print('Backup deleted.');
  }
  if (sub === 'backup-download') {
    const backupId = need(args, 3, 'backup id');
    const dest = path.resolve(need(args, 4, 'destination file'));
    const res = await client.downloadToFile(`/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}/download`, dest);
    return json ? printJson(res) : print(`Saved backup to ${res.filePath} (${formatBytes(res.sizeBytes)}).`);
  }
  if (sub === 'schedule') {
    const action = args.positional[3] ?? 'list';
    if (action === 'list') {
      const res = await client.get<{ tasks: ScheduleTaskView[] }>(`/api/servers/${encodeURIComponent(id)}/schedules`);
      if (json) return printJson(res);
      if (res.tasks.length === 0) return print('No scheduled tasks yet. Add one with: noma server schedule ' + id + ' add --name "Daily backup" --kind backup --cron "0 4 * * *"');
      table(
        ['ID', 'Name', 'Kind', 'Schedule', 'Next run', 'Enabled', 'Last result'],
        res.tasks.map((t) => [t.id, t.name, t.kind, t.cron, t.nextRunAt ? new Date(t.nextRunAt).toLocaleString() : 'n/a', t.enabled ? 'yes' : 'no', t.lastResult ?? '']),
      );
      return;
    }
    if (action === 'add') {
      const kind = flagStr(args, 'kind');
      const name = flagStr(args, 'name') ?? `${kind} task`;
      const cron = flagStr(args, 'cron');
      if (!kind || !cron) throw new NomaError('INVALID_INPUT', 'A task needs --kind and --cron, for example: --kind backup --cron "0 4 * * *".');
      const payload: Record<string, unknown> = {};
      if (flagStr(args, 'command')) payload.command = flagStr(args, 'command');
      if (flagStr(args, 'message')) payload.message = flagStr(args, 'message');
      const res = await client.post<{ task: ScheduleTaskView }>(`/api/servers/${encodeURIComponent(id)}/schedules`, { name, kind, cron, payload, enabled: !flagBool(args, 'disabled') });
      const listed = await client.get<{ tasks: ScheduleTaskView[] }>(`/api/servers/${encodeURIComponent(id)}/schedules`);
      const view = listed.tasks.find((t) => t.id === res.task.id) ?? res.task;
      if (json) return printJson({ task: view });
      print(`Task "${view.name}" created [${view.id}]. Next run: ${view.nextRunAt ? new Date(view.nextRunAt).toLocaleString() : 'n/a'}`);
      return;
    }
    const taskId = need(args, 4, 'task id');
    if (action === 'remove') {
      const res = await client.del(`/api/schedules/${encodeURIComponent(taskId)}`);
      return json ? printJson(res) : print('Task removed.');
    }
    if (action === 'run') {
      const res = await client.post<{ ok: boolean; message: string }>(`/api/schedules/${encodeURIComponent(taskId)}/run`, {});
      if (json) return printJson(res);
      print(res.message);
      if (!res.ok) process.exitCode = 1;
      return;
    }
    throw new NomaError('INVALID_INPUT', `Unknown schedule command "${action}".`, { hint: 'Use list, add, remove or run.' });
  }
  if (sub === 'mods' || sub === 'plugins') {
    const seg = sub;
    const action = args.positional[3] ?? 'list';
    if (action === 'list') {
      const res = await client.get<{ items: Array<import('@noma/shared').ModRecord | import('@noma/shared').PluginRecord> }>(`/api/servers/${encodeURIComponent(id)}/${seg}`);
      if (json) return printJson(res);
      if (res.items.length === 0) return print(`No ${sub} installed.`);
      table(
        ['Name', 'Version', 'Minecraft', 'Status', 'File'],
        res.items.map((m: { name: string; version: string; mcVersions: string[]; compatible: boolean | null; enabled: boolean; issues: string[]; fileName: string }) => [
          m.name,
          m.version,
          m.mcVersions.join(', ') || 'n/a',
          !m.enabled ? 'disabled' : m.compatible === false ? `incompatible: ${m.issues[0] ?? ''}` : m.compatible === null ? 'unknown' : 'ok',
          m.fileName,
        ]),
      );
      return;
    }
    if (action === 'search') {
      const q = args.positional.slice(4).join(' ');
      const res = await client.get<{ results: import('@noma/shared').ContentSearchResult[] }>(`/api/servers/${encodeURIComponent(id)}/${seg}/search?q=${encodeURIComponent(q)}`);
      if (json) return printJson(res);
      table(['Project', 'Title', 'Description', 'Downloads'], res.results.slice(0, 15).map((r) => [r.projectId, r.title, (r.description ?? '').slice(0, 70), r.downloads]));
      return;
    }
    if (action === 'install') {
      const versionId = need(args, 4, 'version id');
      const res = await client.post<{ installed: boolean; fileName: string; restartRequired?: boolean }>(`/api/servers/${encodeURIComponent(id)}/${seg}/install`, { versionId });
      if (json) return printJson(res);
      print(`Installed ${res.fileName}. Restart the server to load it.`);
      return;
    }
    if (action === 'toggle') {
      const fileName = need(args, 4, 'file name');
      const enabled = args.positional[5] !== 'off';
      const res = await client.post(`/api/servers/${encodeURIComponent(id)}/${seg}/toggle`, { fileName, enabled });
      return json ? printJson(res) : print(`${fileName} is now ${enabled ? 'enabled' : 'disabled'}. Restart the server to apply it.`);
    }
    if (action === 'remove') {
      const fileName = need(args, 4, 'file name');
      const res = await client.post(`/api/servers/${encodeURIComponent(id)}/${seg}/remove`, { fileName });
      return json ? printJson(res) : print(`${fileName} removed. Restart the server to apply it.`);
    }
    if (action === 'updates') {
      const res = await client.get<{ updates: import('@noma/shared').UpdateCandidate[] }>(`/api/servers/${encodeURIComponent(id)}/${seg}/updates`);
      if (json) return printJson(res);
      if (res.updates.length === 0) return print('Everything is up to date (for files known to Modrinth).');
      table(['Name', 'Current', 'Available', 'File'], res.updates.map((u) => [u.name, u.current, u.available, u.fileName ?? '']));
      return;
    }
    throw new NomaError('INVALID_INPUT', `Unknown ${sub} command "${action}".`, { hint: 'Use list, search, install, toggle, remove or updates.' });
  }
  if (sub === 'health') {
    const res = await client.get<{ checks: import('@noma/shared').HealthCheck[] }>(`/api/servers/${encodeURIComponent(id)}/health`);
    if (json) return printJson(res);
    for (const c of res.checks) {
      const glyph = c.level === 'ok' ? '✓' : c.level === 'warn' ? '⚠' : c.level === 'error' ? '✗' : '•';
      print(`${glyph} ${c.label}: ${c.detail}`);
      if (c.hint && c.level !== 'ok') print(`   → ${c.hint}`);
    }
    return;
  }
  if (sub === 'diagnostics') {
    const res = await client.get<import('@noma/shared').DiagnosticsReport>(`/api/servers/${encodeURIComponent(id)}/diagnostics`);
    if (json) return printJson(res);
    print(res.text);
    return;
  }
  if (sub === 'network') {
    const res = await client.get<import('@noma/shared').NetworkInfo>(`/api/servers/${encodeURIComponent(id)}/network`);
    if (json) return printJson(res);
    print(`Port: ${res.port}`);
    print(`Local server address: ${res.local}`);
    print(`LAN addresses: ${res.lan.length ? res.lan.map((l) => l.addressWithPort).join(', ') : 'none found'}`);
    print(`Port status: ${res.portMessage}`);
    print(res.publicAddress ? `Public address: ${res.publicAddress}` : 'Public address: not known from this computer (set it up with port forwarding, a VPN or a tunnel).');
    return;
  }
  if (sub === 'worlds') {
    const res = await client.get<{ worlds: import('@noma/shared').WorldInfo[] }>(`/api/servers/${encodeURIComponent(id)}/worlds`);
    if (json) return printJson(res);
    table(['World', 'Folder', 'Exists', 'Size', 'Modified'], res.worlds.map((w) => [w.kind, w.folder, w.exists ? 'yes' : 'no', w.sizeBytes === null ? '' : formatBytes(w.sizeBytes), w.lastModified ? new Date(w.lastModified).toLocaleString() : '']));
    return;
  }
  if (sub === 'update') {
    const res = await client.get<import('@noma/shared').UpdateCheckResult>(`/api/servers/${encodeURIComponent(id)}/updates`);
    if (json) return printJson(res);
    const candidates = [res.serverSoftware, res.minecraft, ...res.mods, ...res.plugins].filter(Boolean) as import('@noma/shared').UpdateCandidate[];
    if (candidates.length === 0) return print('No updates found.');
    table(['Kind', 'Name', 'Current', 'Available'], candidates.map((c) => [c.kind, c.name, c.current, c.available]));
    return;
  }
  if (sub === 'profile') {
    const action = args.positional[3];
    if (action === 'list') {
      const res = await client.get<{ profiles: import('@noma/shared').ServerProfile[] }>('/api/profiles');
      if (json) return printJson(res);
      table(['ID', 'Name', 'Memory', 'JVM args'], res.profiles.map((p) => [p.id, p.name, p.memoryMb ?? '', (p.jvmArgs ?? []).join(' ')]));
      return;
    }
    if (action === 'apply') {
      const profileId = need(args, 4, 'profile id');
      const res = await client.post<{ server: import('@noma/shared').ServerRecord }>(`/api/servers/${encodeURIComponent(id)}/apply-profile`, { profileId });
      if (json) return printJson(res);
      print(`Profile applied to "${res.server.name}".`);
      return;
    }
    throw new NomaError('INVALID_INPUT', 'Use "profile list" or "profile apply <profileId>".');
  }
  throw new NomaError('INVALID_INPUT', `Unknown server command "${sub}".`, { hint: helpHint });
}

async function cmdDiagnostics(args: Args): Promise<void> {
  const id = args.positional[1];
  if (id) {
    const { client } = await connect(args);
    const res = await client.get<import('@noma/shared').DiagnosticsReport>(`/api/servers/${encodeURIComponent(id)}/diagnostics`);
    if (flagBool(args, 'json')) return printJson(res);
    return print(res.text);
  }
  const dataDir = globalDataDir(args);
  const info = readDaemonInfo(dataDir);
  const alive = info ? await pingDaemon(info) : false;
  const report: Record<string, unknown> = {
    version: APP_VERSION,
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    dataDir,
    daemon: { running: alive, url: info?.url ?? null, pid: info?.pid ?? null },
  };
  if (alive && info) {
    const client = new NomaClient({ baseUrl: info.url, token: info.token });
    try {
      report.system = await client.get('/api/system');
      report.java = await client.get('/api/java');
      report.servers = (await client.listServers()).servers.map((s) => ({ id: s.server.id, name: s.server.name, type: s.server.type, version: s.server.mcVersion, status: s.runtime.status }));
    } catch (e) {
      report.error = toNomaError(e).message;
    }
  }
  if (flagBool(args, 'json')) return printJson(report);
  print('Noma diagnostics');
  print(`Version: ${APP_VERSION}  •  ${String(report.platform)}  •  Node ${process.version}`);
  print(`Data folder: ${dataDir}`);
  print(`Local service: ${alive ? `running at ${info!.url}` : 'not running'}`);
  if (report.system) {
    const sys = report.system as import('@noma/shared').SystemInfo;
    print(`System: ${formatBytes(sys.totalMemoryMb * 1024 * 1024)} RAM (${formatBytes(sys.freeMemoryMb * 1024 * 1024)} free), ${sys.cpuCount} CPU threads`);
  }
  if (report.java) {
    const j = report.java as { runtimes: import('@noma/shared').JavaRuntime[] };
    print(`Java runtimes: ${j.runtimes.length === 0 ? 'none found' : j.runtimes.map((r) => `Java ${r.major} (${r.path})`).join(', ')}`);
  }
  if (report.servers) {
    const list = report.servers as Array<{ name: string; status: string; id: string }>;
    print(`Servers: ${list.length === 0 ? 'none' : list.map((s) => `${s.name} [${s.id}] (${s.status})`).join(', ')}`);
  }
  if (report.error) print(`Error: ${String(report.error)}`);
}

// ------------------------------------------------------------------ main

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const group = args.positional[0];
  if (!group && flagBool(args, 'version')) {
    if (flagBool(args, 'json')) return printJson({ version: APP_VERSION });
    print(`Noma Server Manager CLI ${APP_VERSION}`);
    return;
  }
  if (!group || group === 'help' || flagBool(args, 'help')) {
    print(HELP);
    return;
  }
  if (group === 'version') {
    if (flagBool(args, 'json')) return printJson({ version: APP_VERSION });
    print(`Noma Server Manager CLI ${APP_VERSION}`);
    return;
  }
  switch (group) {
    case 'daemon':
      return cmdDaemon(args);
    case 'java':
      return cmdJava(args);
    case 'agent':
      return cmdAgent(args);
    case 'relay':
      return cmdRelay(args);
    case 'probe':
      return cmdProbe(args);
    case 'server':
      return cmdServer(args);
    case 'diagnostics':
      return cmdDiagnostics(args);
    default:
      throw new NomaError('INVALID_INPUT', `Unknown command "${group}".`, { hint: helpHint });
  }
}

main().catch((error: unknown) => {
  const e = toNomaError(error);
  if (process.argv.includes('--json')) {
    printJson({ error: { code: e.code, message: e.message, hint: e.hint } });
  } else {
    process.stderr.write(`Error: ${e.message}\n`);
    if (e.hint) process.stderr.write(`Hint: ${e.hint}\n`);
    if (e.details && process.env.NOMA_DEBUG) process.stderr.write(`Details: ${e.details}\n`);
  }
  process.exitCode = 1;
});
