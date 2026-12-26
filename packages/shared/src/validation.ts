import { err } from './errors';
import { SERVER_TYPES, type ServerType } from './types';

const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export function validateServerName(name: unknown): string {
  if (typeof name !== 'string') throw err.invalid('The server name is missing.');
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 48) throw err.invalid('The server name must be between 1 and 48 characters.');
  if (CONTROL_CHARS.test(trimmed) || /[\r\n]/.test(trimmed)) throw err.invalid('The server name contains invalid characters.');
  return trimmed;
}

export function validateServerType(type: unknown): ServerType {
  if (typeof type !== 'string' || !SERVER_TYPES.includes(type as ServerType)) {
    throw err.invalid('The server software is not supported.');
  }
  return type as ServerType;
}

export function validatePort(port: unknown): number {
  const n = typeof port === 'string' && port.trim() !== '' ? Number(port) : port;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 65535) {
    throw err.invalid('The port must be a whole number between 1 and 65535.');
  }
  return n;
}

export function validateMemoryMb(memoryMb: unknown, safeMaxMb?: number): number {
  const n = typeof memoryMb === 'string' && memoryMb.trim() !== '' ? Number(memoryMb) : memoryMb;
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n)) {
    throw err.invalid('The memory amount must be a whole number of megabytes.');
  }
  if (n < 512) throw err.invalid('Use at least 512 MB of memory for a Minecraft server.');
  if (n > 1024 * 1024) throw err.invalid('That memory amount is not realistic.');
  if (safeMaxMb !== undefined && n > safeMaxMb) {
    throw err.invalid(
      `This computer has ${Math.round(safeMaxMb / 1024 * 10) / 10} GB of RAM that can safely be given to one server. Choose ${safeMaxMb} MB or less.`,
      'Leave memory for Windows and other applications.',
    );
  }
  return n;
}

/** Minecraft commands only - never OS commands. Newlines are never allowed. */
export function validateMinecraftCommand(command: unknown): string {
  if (typeof command !== 'string') throw err.invalid('Type a Minecraft command.');
  let cmd = command.trim();
  if (cmd.startsWith('/')) cmd = cmd.slice(1);
  if (cmd.length === 0) throw err.invalid('Type a Minecraft command.');
  if (cmd.length > 1000) throw err.invalid('That command is too long (maximum 1000 characters).');
  if (/[\r\n\0]/.test(cmd)) throw err.invalid('Commands must be on one line.');
  if (CONTROL_CHARS.test(cmd)) throw err.invalid('The command contains control characters.');
  return cmd;
}

const MANAGED_PREFIXES = ['-javaagent', '-agentpath', '-agentlib', '-Xbootclasspath', '-Djava.class.path', '-Djava.library.path'];

/** Splits a JVM argument string (quotes supported, no shell interpretation). */
export function splitArguments(input: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        current += input[++i];
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        out.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote) throw err.invalid('A quote in the arguments is not closed.');
  if (hasToken) out.push(current);
  return out;
}

/** Validates JVM arguments. They are passed directly to spawn without a shell. */
export function validateJvmArgs(args: unknown): string[] {
  if (!Array.isArray(args)) throw err.invalid('JVM arguments must be a list.');
  if (args.length > 100) throw err.invalid('Too many JVM arguments.');
  const out: string[] = [];
  for (const raw of args) {
    if (typeof raw !== 'string') throw err.invalid('Each JVM argument must be text.');
    const arg = raw.trim();
    if (arg.length === 0) continue;
    if (arg.length > 300) throw err.invalid('A JVM argument is too long.');
    if (/[\r\n\0]/.test(arg) || CONTROL_CHARS.test(arg)) throw err.invalid('A JVM argument contains invalid characters.');
    if (arg === '-jar' || arg === '-cp' || arg === '-classpath' || MANAGED_PREFIXES.some((p) => arg === p || arg.startsWith(p))) {
      throw err.invalid(`The argument ${arg} is managed by Noma and cannot be set here.`);
    }
    if (/^-Xm[sx]/i.test(arg)) {
      throw err.invalid('Memory is set with the Memory slider. -Xms and -Xmx are added automatically.', 'Remove -Xms/-Xmx from the custom JVM arguments and use the Memory setting.');
    }
    if (/^-Xm/i.test(arg)) {
      throw err.invalid(`The argument "${arg}" is not valid.`, 'For example, use -XX:+UseG1GC or -Dfile.encoding=UTF-8.');
    }
    out.push(arg);
  }
  return out;
}

export function validateStartupArgs(args: unknown): string[] {
  if (!Array.isArray(args)) throw err.invalid('Startup arguments must be a list.');
  if (args.length > 30) throw err.invalid('Too many startup arguments.');
  const out: string[] = [];
  for (const raw of args) {
    if (typeof raw !== 'string') throw err.invalid('Each startup argument must be text.');
    const arg = raw.trim();
    if (arg.length === 0) continue;
    if (arg.length > 200 || /[\r\n\0]/.test(arg) || CONTROL_CHARS.test(arg)) {
      throw err.invalid('A startup argument contains invalid characters.');
    }
    out.push(arg);
  }
  return out;
}

export function validateEnv(env: unknown): Record<string, string> {
  if (env === null || env === undefined) return {};
  if (typeof env !== 'object' || Array.isArray(env)) throw err.invalid('Environment variables must be key/value pairs.');
  const out: Record<string, string> = {};
  const entries = Object.entries(env as Record<string, unknown>);
  if (entries.length > 50) throw err.invalid('Too many environment variables.');
  for (const [key, value] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw err.invalid(`The environment variable name "${key}" is not valid.`);
    if (typeof value !== 'string' || value.length > 2000 || /[\r\n\0]/.test(value)) {
      throw err.invalid(`The value of ${key} is not valid.`);
    }
    out[key] = value;
  }
  return out;
}

export function validateShutdownTimeout(seconds: unknown): number {
  const n = typeof seconds === 'string' && seconds.trim() !== '' ? Number(seconds) : seconds;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 5 || n > 600) {
    throw err.invalid('The shutdown timeout must be between 5 and 600 seconds.');
  }
  return n;
}

export function validateCrashRestartSettings(maxRestarts: unknown, windowMinutes: unknown, delaySeconds: unknown): {
  maxRestarts: number;
  restartWindowMinutes: number;
  restartDelaySeconds: number;
} {
  const mr = Number(maxRestarts);
  const wm = Number(windowMinutes);
  const ds = Number(delaySeconds);
  if (!Number.isInteger(mr) || mr < 0 || mr > 20) throw err.invalid('Maximum restarts must be between 0 and 20.');
  if (!Number.isInteger(wm) || wm < 1 || wm > 1440) throw err.invalid('The crash window must be between 1 and 1440 minutes.');
  if (!Number.isInteger(ds) || ds < 0 || ds > 3600) throw err.invalid('The restart delay must be between 0 and 3600 seconds.');
  return { maxRestarts: mr, restartWindowMinutes: wm, restartDelaySeconds: ds };
}

export function validateRestartEveryHours(hours: unknown): number {
  const n = Number(hours);
  if (!Number.isInteger(n) || n < 0 || n > 24) throw err.invalid('Periodic restarts must be between 0 (off) and 24 hours.');
  if (n > 0 && 24 % n !== 0) throw err.invalid('Periodic restarts must use a value that divides 24 hours (1, 2, 3, 4, 6, 8, 12 or 24).');
  return n;
}

export function validateAutoBackup(input: unknown): {
  enabled: boolean;
  everyHours: number;
  maxBackups: number;
  directory: string | null;
} {
  if (input === null || typeof input !== 'object') throw err.invalid('Automatic backup settings are not valid.');
  const o = input as Record<string, unknown>;
  const everyHours = Number(o.everyHours);
  if (![6, 12, 24, 168].includes(everyHours)) throw err.invalid('Choose an automatic backup interval of 6 hours, 12 hours, 1 day or 1 week.');
  const maxBackups = Number(o.maxBackups);
  if (!Number.isInteger(maxBackups) || maxBackups < 1 || maxBackups > 500) throw err.invalid('Maximum backups must be between 1 and 500.');
  let directory: string | null = null;
  if (o.directory !== null && o.directory !== undefined && o.directory !== '') {
    if (typeof o.directory !== 'string' || o.directory.includes('\0') || o.directory.length > 500) {
      throw err.invalid('The backup folder is not valid.');
    }
    directory = o.directory;
  }
  return { enabled: Boolean(o.enabled), everyHours, maxBackups, directory };
}

export function validateMcVersion(version: unknown): string {
  if (typeof version !== 'string' || !/^[A-Za-z0-9._+-]{1,40}$/.test(version)) {
    throw err.invalid('The Minecraft version is not valid.');
  }
  return version;
}

export function validateScheduleCron(cron: unknown): string {
  if (typeof cron !== 'string') throw err.invalid('Enter a schedule.');
  const trimmed = cron.trim();
  if (trimmed.length < 5 || trimmed.length > 100) throw err.invalid('The schedule format is not valid.');
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5 && parts.length !== 6) {
    throw err.invalid('Use a standard 5-part schedule, for example "0 4 * * *" for every day at 04:00.');
  }
  for (const part of parts) {
    if (!/^[A-Za-z0-9*\/,#?\-\s]+$/.test(part)) throw err.invalid('The schedule contains invalid characters.');
  }
  return trimmed;
}

export function validateUuid(uuid: unknown): string | null {
  if (typeof uuid !== 'string') return null;
  const clean = uuid.trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clean)) return null;
  return clean;
}

export function validatePlayerName(name: unknown): string {
  if (typeof name !== 'string') throw err.invalid('Enter a player name.');
  const trimmed = name.trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(trimmed)) {
    throw err.invalid('Minecraft player names use 1 to 16 letters, numbers or underscores.');
  }
  return trimmed;
}

export function validateDiscordWebhook(url: unknown): string {
  if (typeof url !== 'string') throw err.invalid('Enter a Discord webhook URL.');
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw err.invalid('That is not a valid URL.');
  }
  const allowedHosts = new Set(['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com']);
  if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname.toLowerCase())) {
    throw err.invalid('Use a Discord webhook URL from discord.com (https://discord.com/api/webhooks/...).');
  }
  if (!/^\/api\/webhooks\/\d+\/[\w-]+$/.test(parsed.pathname)) {
    throw err.invalid('That does not look like a Discord webhook URL.');
  }
  return trimmed;
}

export function validateEmail(email: unknown): string {
  if (typeof email !== 'string') throw err.invalid('Enter your email address.');
  const trimmed = email.trim().toLowerCase();
  if (trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
    throw err.invalid('Enter a valid email address.');
  }
  return trimmed;
}

export function validatePassword(password: unknown): string {
  if (typeof password !== 'string') throw err.invalid('Enter a password.');
  if (password.length < 8) throw err.invalid('Use a password with at least 8 characters.');
  if (password.length > 200) throw err.invalid('The password is too long (maximum 200 characters).');
  return password;
}

export function validateHttpUrl(url: unknown, label = 'URL'): string {
  if (typeof url !== 'string') throw err.invalid(`Enter a ${label}.`);
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw err.invalid(`That is not a valid ${label}.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw err.invalid(`The ${label} must start with http:// or https://.`);
  }
  if (trimmed.length > 500) throw err.invalid(`The ${label} is too long.`);
  return parsed.toString().replace(/\/$/, '');
}

/** Generic string field helper for JSON bodies. */
export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
