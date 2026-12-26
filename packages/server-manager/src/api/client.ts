import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import {
  NomaError,
  type ActivityLogRecord,
  type AppSettings,
  type BackupRecord,
  type BackupRestoreResult,
  type ConsoleLine,
  type ContentSearchResult,
  type ContentVersion,
  type DiagnosticsReport,
  type DiscordSettingsView,
  type DirectoryListing,
  type FileContent,
  type HealthCheck,
  type ImportDetection,
  type JavaRuntime,
  type MetricSample,
  type ModRecord,
  type NetworkInfo,
  type NomaEvent,
  type NotificationRecord,
  type PlayerAction,
  type PlayerEntry,
  type PluginRecord,
  type ProfileInput,
  type PropertiesView,
  type RuntimeInstallResult,
  type RuntimeSnapshot,
  type ScheduleTask,
  type ScheduleTaskInput,
  type ScheduleTaskView,
  type ServerCreateInput,
  type ServerProfile,
  type ServerRecord,
  type ServerSummary,
  type ServerUpdateInput,
  type ServerType,
  type SystemInfo,
  type UpdateApplyResult,
  type UpdateCheckResult,
  type VersionDescriptor,
  type WorldInfo,
  type ResolvedVersion,
} from '@noma/shared';

export interface NomaClientOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export interface EventHandlers {
  onEvent: (event: NomaEvent | { type: 'hello'; data: unknown }) => void;
  onOpen?: () => void;
  onClose?: (error?: string) => void;
}

interface RequestOptions {
  timeoutMs?: number;
}

/**
 * Typed HTTP client for the Noma API. Used by the desktop app (through its main process), the CLI,
 * the remote agent tests and the web SaaS (to reach agents).
 */
export class NomaClient {
  readonly baseUrl: string;
  readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: NomaClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async toError(res: Response): Promise<NomaError> {
    let code = 'INTERNAL_ERROR';
    let message = `The request failed (HTTP ${res.status}).`;
    let hint: string | null = null;
    let details: string | null = null;
    try {
      const text = await res.text();
      const parsed = JSON.parse(text) as { error?: { code?: string; message?: string; hint?: string | null; details?: string | null } };
      if (parsed?.error) {
        code = parsed.error.code ?? code;
        message = parsed.error.message ?? message;
        hint = parsed.error.hint ?? null;
        details = parsed.error.details ?? null;
      }
    } catch {
      // Non-JSON error body.
    }
    if (res.status === 401 && code === 'INTERNAL_ERROR') {
      code = 'UNAUTHORIZED';
      message = 'Authentication failed. The connection token is not valid.';
    }
    return new NomaError(code, message, { hint, details, httpStatus: res.status });
  }

  async request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const name = (e as Error)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new NomaError('TIMEOUT', 'The request took too long and was stopped.', {
          hint: 'The server manager may be busy or not running.',
          details: e instanceof Error ? e.message : String(e),
        });
      }
      throw new NomaError('CONNECTION_FAILED', 'Could not reach the Noma service.', {
        hint: 'Make sure the local Noma service is running (try starting the app or the CLI again).',
        details: e instanceof Error ? e.message : String(e),
      });
    }
    if (!res.ok) throw await this.toError(res);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new NomaError('INVALID_RESPONSE', 'The Noma service sent an unexpected response.');
    }
  }

  get<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('GET', path, undefined, options);
  }

  post<T>(path: string, body: unknown = {}, options?: RequestOptions): Promise<T> {
    return this.request<T>('POST', path, body, options);
  }

  put<T>(path: string, body: unknown = {}, options?: RequestOptions): Promise<T> {
    return this.request<T>('PUT', path, body, options);
  }

  patch<T>(path: string, body: unknown = {}, options?: RequestOptions): Promise<T> {
    return this.request<T>('PATCH', path, body, options);
  }

  del<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>('DELETE', path, body, options);
  }

  async health(): Promise<{ ok: boolean; version: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new NomaError('CONNECTION_FAILED', 'The Noma service is not healthy.');
    return (await res.json()) as { ok: boolean; version: string };
  }

  // ---------------------------------------------------------------- events
  /**
   * Subscribes to the server-sent event stream. Reconnects automatically until `signal` is aborted.
   */
  async subscribeEvents(handlers: EventHandlers, signal: AbortSignal): Promise<void> {
    let lastError: string | undefined;
    while (!signal.aborted) {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/api/events`, {
          headers: { Authorization: `Bearer ${this.token}`, Accept: 'text/event-stream' },
          signal,
        });
        if (!res.ok || !res.body) {
          if (res.status === 401) {
            handlers.onClose?.('Authentication failed for events.');
            return;
          }
          throw new Error(`HTTP ${res.status}`);
        }
        handlers.onOpen?.();
        lastError = undefined;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const dataLines = frame
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trim());
            if (dataLines.length === 0) continue;
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as NomaEvent;
              if (!signal.aborted) handlers.onEvent(parsed);
            } catch {
              // Ignore malformed frames.
            }
          }
        }
        if (signal.aborted) break;
        handlers.onClose?.();
      } catch (e) {
        if (signal.aborted) break;
        lastError = e instanceof Error ? e.message : String(e);
        handlers.onClose?.(lastError);
      }
      await delay(1500, signal);
    }
  }

  // ---------------------------------------------------------------- upload / download
  private async uploadStream(path: string, filePath: string, timeoutMs = 60 * 60_000): Promise<unknown> {
    const st = await fs.stat(filePath);
    const stream = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream<Uint8Array>;
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(st.size),
        Accept: 'application/json',
      },
      body: stream,
      duplex: 'half',
      signal: AbortSignal.timeout(timeoutMs),
    } as RequestInit & { duplex: 'half' });
    if (!res.ok) throw await this.toError(res);
    return res.json();
  }

  uploadFile(serverId: string, dirPath: string, fileName: string, filePath: string): Promise<{ uploaded: boolean; path: string; sizeBytes: number }> {
    const qs = new URLSearchParams({ path: dirPath, name: fileName });
    return this.uploadStream(`/api/servers/${encodeURIComponent(serverId)}/files/upload?${qs.toString()}`, filePath) as Promise<{ uploaded: boolean; path: string; sizeBytes: number }>;
  }

  uploadWorldArchive(serverId: string, worldFolder: string, archiveFile: string): Promise<{ worlds: WorldInfo[] }> {
    return this.uploadStream(`/api/servers/${encodeURIComponent(serverId)}/worlds/${encodeURIComponent(worldFolder)}/replace`, archiveFile) as Promise<{ worlds: WorldInfo[] }>;
  }

  async downloadToFile(path: string, destFile: string, timeoutMs = 60 * 60_000): Promise<{ filePath: string; sizeBytes: number }> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw await this.toError(res);
    if (!res.body) throw new NomaError('INVALID_RESPONSE', 'The download returned no data.');
    const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
    await pipeline(nodeStream, createWriteStream(destFile));
    const st = await fs.stat(destFile);
    return { filePath: destFile, sizeBytes: st.size };
  }

  // ---------------------------------------------------------------- convenience wrappers
  listServers(): Promise<{ servers: ServerSummary[] }> {
    return this.get('/api/servers');
  }
  createServer(input: ServerCreateInput): Promise<{ server: ServerRecord; runtime: RuntimeSnapshot }> {
    return this.post('/api/servers', input, { timeoutMs: 120_000 });
  }
  installServer(id: string): Promise<{ server: ServerRecord; runtime: RuntimeSnapshot }> {
    return this.post(`/api/servers/${id}/install`, {}, { timeoutMs: 35 * 60_000 });
  }
  startServer(id: string): Promise<{ runtime: RuntimeSnapshot }> {
    return this.post(`/api/servers/${id}/start`, {}, { timeoutMs: 60_000 });
  }
  stopServer(id: string, force = false): Promise<{ runtime: RuntimeSnapshot }> {
    return this.post(`/api/servers/${id}/stop`, { force }, { timeoutMs: 15 * 60_000 });
  }
  restartServer(id: string): Promise<{ runtime: RuntimeSnapshot }> {
    return this.post(`/api/servers/${id}/restart`, {}, { timeoutMs: 15 * 60_000 });
  }
  getConsole(id: string, after?: number, limit = 500): Promise<{ lines: ConsoleLine[]; lastSeq: number; running: boolean }> {
    const qs = new URLSearchParams();
    if (after !== undefined) qs.set('after', String(after));
    qs.set('limit', String(limit));
    return this.get(`/api/servers/${id}/console?${qs.toString()}`);
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

export type {
  ActivityLogRecord,
  AppSettings,
  BackupRecord,
  BackupRestoreResult,
  ConsoleLine,
  ContentSearchResult,
  ContentVersion,
  DiagnosticsReport,
  DiscordSettingsView,
  DirectoryListing,
  FileContent,
  HealthCheck,
  ImportDetection,
  JavaRuntime,
  MetricSample,
  ModRecord,
  NetworkInfo,
  NotificationRecord,
  PlayerAction,
  PlayerEntry,
  PluginRecord,
  ProfileInput,
  PropertiesView,
  ResolvedVersion,
  RuntimeInstallResult,
  ScheduleTask,
  ScheduleTaskInput,
  ScheduleTaskView,
  ServerCreateInput,
  ServerProfile,
  ServerUpdateInput,
  ServerType,
  SystemInfo,
  UpdateApplyResult,
  UpdateCheckResult,
  VersionDescriptor,
  WorldInfo,
};
