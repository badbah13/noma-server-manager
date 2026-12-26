import { stripFormatting, type ConsoleLevel } from '@noma/shared';
import { parseListResponse } from '@noma/minecraft';

export interface ParsedConsole {
  text: string;
  level: ConsoleLevel;
  message: string;
  ready: boolean;
  joined: string | null;
  left: string | null;
  tps: number | null;
  list: { online: number; max: number | null; players: string[] } | null;
  chat: { player: string; message: string } | null;
}

const LEVEL_TAG = /\[([^\]]*?)\/(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\]/i;

function extractMessage(clean: string): string {
  // "[19:21:01] [Server thread/INFO]: Done (4.231s)!" -> "Done (4.231s)!"
  // "[19:21:01] [Server thread/INFO] [minecraft/DedicatedServer]: Done" -> "Done"
  const marker = ']: ';
  const idx = clean.lastIndexOf(marker);
  if (idx !== -1 && /^(\[[^\]]*\]\s*)+/.test(clean)) return clean.slice(idx + marker.length).trim();
  const marker2 = ']:';
  const idx2 = clean.lastIndexOf(marker2);
  if (idx2 !== -1 && idx2 > clean.length - 3 && /^(\[[^\]]*\]\s*)+/.test(clean)) return '';
  // Bukkit/Paper lines sometimes look like "[19:21:01 INFO]: message"
  const alt = /^\[[^\]]*?(?:INFO|WARN|ERROR|DEBUG|TRACE)\]:\s?(.*)$/i.exec(clean);
  if (alt) return (alt[1] ?? '').trim();
  // Bedrock Dedicated Server lines look like "[2026-12-23 01:15:40:410 INFO] message"
  const bedrock = /^\[[^\]]*?(?:INFO|WARN|WARNING|ERROR|DEBUG|TRACE)\]\s?(.*)$/i.exec(clean);
  if (bedrock) return (bedrock[1] ?? '').trim();
  return clean.trim();
}

/** Parses one line of Minecraft server output. Pure function (used by the UI-independent engine). */
export function parseConsoleLine(rawLine: string, stream: 'stdout' | 'stderr' | 'system' = 'stdout'): ParsedConsole {
  const raw = rawLine.replace(/\r$/, '');
  const clean = stripFormatting(raw).trim();
  let level: ConsoleLevel = 'info';
  const tag = LEVEL_TAG.exec(clean) ?? /\[[^\]]*?\b(WARN|WARNING|ERROR|FATAL|DEBUG|TRACE|INFO)\]\s/.exec(clean);
  if (tag) {
    const t = (tag[2] ?? tag[1] ?? '').toUpperCase();
    if (t === 'WARN' || t === 'WARNING') level = 'warn';
    else if (t === 'ERROR' || t === 'FATAL') level = 'error';
    else if (t === 'DEBUG' || t === 'TRACE') level = 'debug';
  } else if (stream === 'stderr') {
    level = 'error';
  }
  if (stream === 'system') level = 'system';

  const message = extractMessage(clean);
  const result: ParsedConsole = {
    text: clean,
    level,
    message,
    ready: false,
    joined: null,
    left: null,
    tps: null,
    list: null,
    chat: null,
  };
  if (stream === 'system') return result;

  const chat = /^<([A-Za-z0-9_]{1,16})>\s?(.*)$/.exec(message);
  if (chat) {
    result.level = 'chat';
    result.chat = { player: chat[1]!, message: chat[2] ?? '' };
    return result;
  }

  if (/^Done \(\d+(?:[.,]\d+)?s\)!/.test(message) || /^Done preparing level /.test(message) || /^Server started\.?$/i.test(message)) {
    result.ready = true;
    result.text = clean;
    return result;
  }
  const joined = /^([A-Za-z0-9_]{1,16})(?:\[\/[^\]]*\])? joined the game$/.exec(message) ?? /^Player Spawned: ([A-Za-z0-9_]{1,16})(?:\b.*)?$/.exec(message);
  if (joined) {
    result.joined = joined[1]!;
    return result;
  }
  const left = /^([A-Za-z0-9_]{1,16})(?: left the game|lost connection: .*)$/.exec(message) ?? /^Player disconnected: ([A-Za-z0-9_]{1,16})(?:\b.*)?$/.exec(message);
  if (left) {
    result.left = left[1]!;
    return result;
  }
  const tps = /^TPS from last [\dsmh, ]+:\s*(.+)$/i.exec(message);
  if (tps) {
    // Some locales print TPS with a decimal comma ("19,7").
    const values = (tps[1]!.match(/\d+(?:[.,]\d+)?/g) ?? []).map((v) => Number(v.replace(',', '.'))).filter((n) => Number.isFinite(n));
    if (values.length > 0) {
      result.tps = Math.min(values[0]!, 20);
      return result;
    }
  }
  const list = parseListResponse(message);
  if (list) {
    result.list = list;
    return result;
  }
  return result;
}

/** Detects common causes from the last lines of a crashed server. */
export function analyzeCrash(tailLines: string[], exitCode: number | null, serverType: string): { reason: 'out_of_memory' | 'java_crash' | 'mod_crash' | 'server_crash' | 'unknown'; summary: string; details: string[] } {
  const tail = tailLines.join('\n');
  const details: string[] = [];
  if (/java\.lang\.OutOfMemoryError|GC overhead limit exceeded|There is insufficient memory for the Java Runtime Environment|Could not reserve enough space for/i.test(tail)) {
    details.push('Found an OutOfMemoryError in the server output.');
    return {
      reason: 'out_of_memory',
      summary: 'The server ran out of memory.',
      details: [...details, 'Increase the server memory or reduce view/simulation distance and player count.'],
    };
  }
  if (/UnsupportedClassVersionError|java\.lang\.UnsupportedClassVersionError/i.test(tail)) {
    return {
      reason: 'java_crash',
      summary: 'The server was started with the wrong Java version.',
      details: ['Java reported UnsupportedClassVersionError.', 'Select the Java version required by this Minecraft version.'],
    };
  }
  const exceptionLine = [...tailLines].reverse().find((l) => /Exception|Error|Caused by:/.test(l));
  if (exceptionLine) {
    details.push(`Last error line: ${stripFormatting(exceptionLine).slice(0, 300)}`);
    if (serverType !== 'vanilla' && /(mod|fabric|forge|neoforge|mixin)/i.test(tail)) {
      return {
        reason: 'mod_crash',
        summary: 'The server stopped because of an error, possibly caused by a mod.',
        details: [...details, 'Check the crash report or latest log for the mod name.'],
      };
    }
    if (/Exception|Error/.test(tail)) {
      return {
        reason: 'server_crash',
        summary: 'The server stopped because of an error.',
        details,
      };
    }
  }
  if (/Killed|SIGKILL|SIGSEGV|EXCEPTION_ACCESS_VIOLATION|hs_err_pid/i.test(tail)) {
    return {
      reason: 'java_crash',
      summary: 'Java crashed while running the server.',
      details: ['Look for an hs_err_pid file in the server folder.', 'This can be caused by a bug in Java, a mod or missing system memory.'],
    };
  }
  return {
    reason: 'unknown',
    summary: `The server stopped unexpectedly (exit code ${exitCode ?? 'unknown'}).`,
    details: ['Check the latest log and any file in the crash-reports folder.'],
  };
}

/** Formats a log line stored on disk: "[ISO] raw line". */
export function formatLogFileLine(ts: number, raw: string): string {
  return `[${new Date(ts).toISOString()}] ${raw.replace(/\r?\n/g, ' ')}`;
}

export function parseLogFileLine(line: string): { ts: number; raw: string } {
  const m = /^\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]\s?(.*)$/.exec(line);
  if (m) {
    const ts = Date.parse(m[1]!);
    if (Number.isFinite(ts)) return { ts, raw: m[2] ?? '' };
  }
  return { ts: Date.now(), raw: line };
}
