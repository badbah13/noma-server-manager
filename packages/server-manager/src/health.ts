import fs from 'node:fs/promises';
import path from 'node:path';
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  type AppSettings,
  type BackupRecord,
  type DiagnosticsReport,
  type HealthCheck,
  type JavaCompatibility,
  type JavaRuntime,
  type ModRecord,
  type PluginRecord,
  type RuntimeSnapshot,
  type ServerRecord,
} from '@noma/shared';
import type { AppLogger } from './logger';
import { getDiskSpace } from './metrics';

export interface HealthInput {
  server: ServerRecord;
  runtime: RuntimeSnapshot;
  settings: AppSettings;
  backups: BackupRecord[];
  mods: ModRecord[];
  plugins: PluginRecord[];
  system: { totalMemoryMb: number; freeMemoryMb: number };
  java: { runtime: JavaRuntime | null; compatibility: JavaCompatibility; error: string | null };
  port: { available: boolean; message: string };
  serverFiles: { ok: boolean; detail: string };
  world: { exists: boolean; name: string; levelDat: boolean };
  eulaAccepted: boolean;
  latestCrashLog: string | null;
  maxBackupAgeDays?: number;
}

function glyph(level: HealthCheck['level']): string {
  if (level === 'ok') return '✓';
  if (level === 'warn') return '⚠';
  if (level === 'error') return '✗';
  return '•';
}

/** Computes the health checks shown on the Health page and in diagnostics. */
export async function runHealthChecks(input: HealthInput): Promise<HealthCheck[]> {
  const { server, runtime, settings } = input;
  const checks: HealthCheck[] = [];
  const add = (id: string, label: string, level: HealthCheck['level'], detail: string, hint: string | null = null) => {
    checks.push({ id, label, level, detail, hint });
  };

  const isBedrock = server.type === 'bedrock';
  // Java (not used by Bedrock Dedicated Server)
  if (!isBedrock) {
    if (input.java.error) {
      add('java', 'Java', 'error', input.java.error, 'Select a Java installation in Settings or download a runtime.');
    } else if (input.java.runtime) {
      if (input.java.compatibility.compatible) {
        add('java', 'Java', 'ok', `Java ${input.java.runtime.major} (${input.java.runtime.version}, ${input.java.runtime.vendor}) is compatible.`);
      } else {
        add('java', 'Java', 'error', input.java.compatibility.message, 'Pick a compatible Java runtime in the server settings.');
      }
      const arch = input.java.runtime.architecture;
      const archOk = arch === 'amd64' || arch === 'x86_64' || arch === 'x64' || arch === 'aarch64' || arch === 'arm64' || arch === 'unknown';
      add('java-arch', 'Java architecture', archOk ? 'ok' : 'warn', archOk ? `Architecture: ${arch}` : `Unusual Java architecture: ${arch}`, archOk ? null : 'Use a 64-bit Java runtime.');
    } else {
      add('java', 'Java', 'error', 'No Java runtime selected.', 'Select a Java installation in Settings.');
    }
  }

  // RAM (the Java memory limit only applies to Java Edition)
  const freeMb = input.system.freeMemoryMb;
  const totalMb = input.system.totalMemoryMb;
  if (!isBedrock) {
    if (server.memoryMb > totalMb - 512) {
      add('ram', 'RAM', 'error', `The server is set to ${server.memoryMb} MB, but this computer only has ${totalMb} MB of RAM.`, 'Lower the memory allocation.');
    } else if (freeMb < server.memoryMb) {
      add('ram', 'RAM', 'warn', `Only ${formatBytes(freeMb * 1024 * 1024)} RAM is free now; the server is set to use up to ${formatBytes(server.memoryMb * 1024 * 1024)}.`, 'Close other programs or lower the server memory.');
    } else {
      add('ram', 'RAM', 'ok', `${formatBytes(freeMb * 1024 * 1024)} free RAM; server limit ${formatBytes(server.memoryMb * 1024 * 1024)}.`);
    }
  }

  // Disk
  const space = await getDiskSpace(server.dir).catch(() => ({ freeBytes: null, totalBytes: null }));
  if (space.freeBytes === null) {
    add('disk', 'Disk space', 'warn', 'Free disk space could not be read.');
  } else {
    const freeMbDisk = space.freeBytes / 1024 / 1024;
    if (freeMbDisk < 512) add('disk', 'Disk space', 'error', `Only ${formatBytes(space.freeBytes)} free on the server drive.`, 'Free up disk space or backups will fail.');
    else if (freeMbDisk < 2048) add('disk', 'Disk space', 'warn', `${formatBytes(space.freeBytes)} free on the server drive.`, 'Backups and world growth need disk space.');
    else add('disk', 'Disk space', 'ok', `${formatBytes(space.freeBytes)} free on the server drive.`);
  }

  // Port
  const running = runtime.status === 'online' || runtime.status === 'starting';
  if (running) {
    add('port', 'Port', input.port.available ? 'ok' : 'warn', input.port.message, input.port.available ? null : 'The server is running but its port does not answer yet. It may still be starting.');
  } else {
    add('port', 'Port', input.port.available ? 'ok' : 'error', input.port.message, input.port.available ? null : 'Change the port in the server settings or stop the other program using it.');
  }

  // Process
  if (running) {
    add('process', 'Server process', 'ok', `Server is ${runtime.status}${runtime.pid ? ` (PID ${runtime.pid})` : ''}.`);
  } else if (runtime.status === 'crashed') {
    add('process', 'Server process', 'error', 'The server stopped unexpectedly the last time it ran.', 'Open the crash report on the Overview page.');
  } else {
    add('process', 'Server process', 'info', 'The server is stopped.');
  }

  // Server files
  add('server-files', 'Server files', input.serverFiles.ok ? 'ok' : 'error', input.serverFiles.detail, input.serverFiles.ok ? null : 'Reinstall the server software or run Diagnostics.');

  // World
  if (input.world.exists && input.world.levelDat) {
    add('world', 'World', 'ok', `World "${input.world.name}" was found.`);
  } else if (runtime.startedAt || server.lastStartedAt) {
    add('world', 'World', 'warn', `World "${input.world.name}" is incomplete (level.dat is missing).`, 'Restore a backup of the world or start the server to create a new one.');
  } else {
    add('world', 'World', 'info', `World "${input.world.name}" will be created on the first start.`);
  }

  // EULA (the Java Edition EULA file is not used by Bedrock Dedicated Server)
  if (!isBedrock) {
    if (input.eulaAccepted) {
      add('eula', 'Minecraft EULA', 'ok', 'The Minecraft EULA is accepted.');
    } else {
      add('eula', 'Minecraft EULA', 'warn', 'The Minecraft EULA has not been accepted.', 'Accept the EULA in the server settings before starting the server.');
    }
  }

  // Mods
  if (input.mods.length > 0) {
    const bad = input.mods.filter((m) => m.compatible === false);
    if (bad.length > 0) {
      add('mods', 'Mods', 'warn', `${bad.length} of ${input.mods.length} mods may be incompatible: ${bad.slice(0, 3).map((m) => m.name).join(', ')}${bad.length > 3 ? ', …' : ''}.`, 'Open the Mods page to see the details.');
    } else {
      add('mods', 'Mods', 'ok', `${input.mods.length} mod${input.mods.length === 1 ? '' : 's'} installed, no problems found.`);
    }
  } else if (server.type === 'fabric' || server.type === 'forge' || server.type === 'neoforge') {
    add('mods', 'Mods', 'info', 'No mods are installed.');
  }

  // Plugins
  if (input.plugins.length > 0) {
    const bad = input.plugins.filter((p) => p.compatible === false);
    if (bad.length > 0) {
      add('plugins', 'Plugins', 'warn', `${bad.length} of ${input.plugins.length} plugins may be incompatible: ${bad.slice(0, 3).map((p) => p.name).join(', ')}${bad.length > 3 ? ', …' : ''}.`, 'Open the Plugins page to see the details.');
    } else {
      add('plugins', 'Plugins', 'ok', `${input.plugins.length} plugin${input.plugins.length === 1 ? '' : 's'} installed, no problems found.`);
    }
  } else if (server.type === 'paper' || server.type === 'purpur') {
    add('plugins', 'Plugins', 'info', 'No plugins are installed.');
  }

  // Backups
  const sorted = input.backups.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const latest = sorted[0];
  const maxAgeDays = input.maxBackupAgeDays ?? 7;
  if (!latest) {
    add('backups', 'Backups', 'warn', 'No backup exists yet.', 'Create a backup from the Backups page or turn on automatic backups.');
  } else {
    const ageDays = (Date.now() - Date.parse(latest.createdAt)) / 86400000;
    if (ageDays > maxAgeDays) {
      add('backups', 'Backups', 'warn', `The last backup is ${Math.floor(ageDays)} days old (${formatDateTime(latest.createdAt)}).`, 'Create a new backup or enable automatic backups.');
    } else {
      add('backups', 'Backups', 'ok', `Last backup: ${formatDateTime(latest.createdAt)} (${formatBytes(latest.sizeBytes)}).`);
    }
  }

  // Players
  if (running) {
    const n = runtime.playersOnline.length;
    add('players', 'Players', 'ok', `${n} player${n === 1 ? '' : 's'} online${runtime.playersMax ? ` of ${runtime.playersMax}` : ''}.`);
  }

  // Crash history
  if (runtime.crash) {
    add('crash', 'Crash history', 'warn', `${runtime.crash.summary} (${formatDateTime(runtime.crash.at)})`, 'Open the crash report on the Overview page.');
  }

  // Disk low notification threshold
  if (space.freeBytes !== null && space.freeBytes / 1024 / 1024 < settings.diskLowThresholdMb) {
    add('disk-low', 'Low disk warning', 'warn', `Free disk space is below the warning level (${settings.diskLowThresholdMb} MB).`);
  }

  return checks;
}

export function formatDiagnosticsReport(server: ServerRecord, runtime: RuntimeSnapshot, checks: HealthCheck[], extra: { appVersion: string; platform: string; arch: string; totalMemoryMb: number; freeMemoryMb: number }): DiagnosticsReport {
  const errors = checks.filter((c) => c.level === 'error').length;
  const warnings = checks.filter((c) => c.level === 'warn').length;
  const passed = checks.filter((c) => c.level === 'ok').length;
  const lines: string[] = [];
  lines.push('Noma Server Manager - Diagnostics');
  lines.push(`Created: ${new Date().toISOString()}`);
  lines.push(`Server: ${server.name} (${server.type} ${server.mcVersion}${server.loaderVersion ? `, loader ${server.loaderVersion}` : ''}${server.build ? `, build ${server.build}` : ''})`);
  lines.push(`Folder: ${server.dir}`);
  lines.push(`Status: ${runtime.status}${runtime.pid ? ` (PID ${runtime.pid})` : ''}`);
  lines.push(server.type === 'bedrock' ? `Bedrock Dedicated Server: ${path.join(server.dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server')} (UDP port ${server.port})` : `Java: ${server.javaPath} (set to ${server.memoryMb} MB)`);
  lines.push(`System: ${extra.platform}/${extra.arch}, ${formatBytes(extra.totalMemoryMb * 1024 * 1024)} RAM (${formatBytes(extra.freeMemoryMb * 1024 * 1024)} free), app ${extra.appVersion}`);
  lines.push(`Uptime: ${formatDuration(runtime.uptimeSeconds)}`);
  lines.push('');
  lines.push('Checks:');
  for (const c of checks) {
    lines.push(`${glyph(c.level)} ${c.label}: ${c.detail}`);
    if (c.hint) lines.push(`    → ${c.hint}`);
  }
  lines.push('');
  lines.push(`Summary: ${passed} passed, ${warnings} warning${warnings === 1 ? '' : 's'}, ${errors} error${errors === 1 ? '' : 's'}.`);
  if (errors > 0) lines.push('Fix the errors marked with ✗ first. Warnings marked with ⚠ may still let the server run, but can cause problems.');

  const summary = errors > 0 ? `${errors} problem${errors === 1 ? '' : 's'} found` : warnings > 0 ? `${warnings} warning${warnings === 1 ? '' : 's'}` : 'All checks passed';
  return {
    serverId: server.id,
    createdAt: new Date().toISOString(),
    checks,
    summary,
    text: lines.join('\n'),
  };
}

/** Reads the newest crash report file from the server's crash-reports folder (if any). */
export async function readLatestCrashReport(serverDir: string): Promise<{ file: string; content: string } | null> {
  const dir = path.join(serverDir, 'crash-reports');
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return null;
  }
  const candidates = files.filter((f) => f.endsWith('.txt'));
  if (candidates.length === 0) return null;
  const withTime = await Promise.all(
    candidates.map(async (f) => {
      const st = await fs.stat(path.join(dir, f)).catch(() => null);
      return { f, t: st?.mtimeMs ?? 0 };
    }),
  );
  withTime.sort((a, b) => b.t - a.t);
  const newest = withTime[0]!;
  try {
    const content = await fs.readFile(path.join(dir, newest.f), 'utf8');
    return { file: path.join(dir, newest.f), content: content.slice(0, 200_000) };
  } catch {
    return null;
  }
}

export function logHealthReport(logger: AppLogger, report: DiagnosticsReport): void {
  logger.info('diagnostics', `Report for ${report.serverId}: ${report.summary}`);
}
