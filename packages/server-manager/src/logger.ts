import fs from 'node:fs/promises';
import { createWriteStream, type WriteStream } from 'node:fs';
import path from 'node:path';

const SECRET_PATTERNS: Array<{ re: RegExp; replace: string }> = [
  { re: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/gi, replace: 'https://discord.com/api/webhooks/[REDACTED]' },
  { re: /(Authorization\s*[:=]\s*)(?:Bearer\s+)?[A-Za-z0-9._~+/=-]{8,}/gi, replace: '$1[REDACTED]' },
  { re: /((?:token|password|secret|webhook)\s*[=:]\s*)([^\s"']{4,})/gi, replace: '$1[REDACTED]' },
  { re: /(rcon\.password=)(.+)/gi, replace: '$1[REDACTED]' },
  { re: /(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, replace: '$1$2:[REDACTED]@' },
];

/** Removes secrets from text before it is written to application logs. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const { re, replace } of SECRET_PATTERNS) out = out.replace(re, replace);
  return out;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Application log: logs/application/application-YYYY-MM-DD.log. Never log secrets. */
export class AppLogger {
  private readonly dir: string;
  private stream: WriteStream | null = null;
  private streamDate = '';
  private readonly minLevel: LogLevel;

  constructor(dir: string, minLevel: LogLevel = 'info') {
    this.dir = dir;
    this.minLevel = minLevel;
  }

  private levelOk(level: LogLevel): boolean {
    const order: LogLevel[] = ['debug', 'info', 'warn', 'error'];
    return order.indexOf(level) >= order.indexOf(this.minLevel);
  }

  private async ensureStream(): Promise<WriteStream> {
    const date = new Date().toISOString().slice(0, 10);
    if (this.stream && this.streamDate === date) return this.stream;
    if (this.stream) {
      await new Promise<void>((resolve) => this.stream!.end(() => resolve()));
      this.stream = null;
    }
    await fs.mkdir(this.dir, { recursive: true });
    this.stream = createWriteStream(path.join(this.dir, `application-${date}.log`), { flags: 'a' });
    this.stream.on('error', () => {
      // Logging must never crash the app.
    });
    this.streamDate = date;
    return this.stream;
  }

  log(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>): void {
    if (!this.levelOk(level)) return;
    const safeMessage = redactSecrets(message);
    let metaText = '';
    if (meta) {
      try {
        metaText = ` ${redactSecrets(JSON.stringify(meta))}`;
      } catch {
        metaText = ' [meta not serialisable]';
      }
    }
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] [${scope}] ${safeMessage}${metaText}`;
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    void this.ensureStream()
      .then((stream) => {
        stream.write(`${line}\n`);
      })
      .catch(() => undefined);
  }

  debug(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.log('debug', scope, message, meta);
  }
  info(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.log('info', scope, message, meta);
  }
  warn(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.log('warn', scope, message, meta);
  }
  error(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.log('error', scope, message, meta);
  }

  async close(): Promise<void> {
    if (!this.stream) return;
    await new Promise<void>((resolve) => this.stream!.end(() => resolve()));
    this.stream = null;
  }
}

/** Simple logger used before the data folder is known (startup errors). */
export function earlyLog(message: string): void {
  console.error(`[noma] ${redactSecrets(message)}`);
}
