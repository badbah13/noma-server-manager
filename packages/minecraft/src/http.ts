import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { NomaError, generateId, type ChecksumType } from '@noma/shared';

const USER_AGENT = 'NomaServerManager/1.0 (+local desktop app)';

export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
  accept?: string;
  method?: 'GET' | 'POST';
  body?: string;
}

async function fetchWithRetry(url: string, options: FetchOptions = {}): Promise<Response> {
  const { timeoutMs = 20_000, retries = 2, headers = {}, accept } = options;
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: options.method ?? 'GET',
        body: options.body,
        headers: {
          'User-Agent': USER_AGENT,
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(accept ? { Accept: accept } : {}),
          ...headers,
        },
        signal: controller.signal,
        redirect: 'follow',
      });
      return res;
    } catch (e) {
      lastError = e;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new NomaError('UPSTREAM_ERROR', `Could not reach the download service for ${new URL(url).hostname}.`, {
    hint: 'Check your internet connection and try again.',
    details: reason,
  });
}

export async function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  const res = await fetchWithRetry(url, { ...options, accept: options.accept ?? 'application/json' });
  if (!res.ok) {
    throw new NomaError('UPSTREAM_ERROR', `The download service returned an error (HTTP ${res.status}) for ${new URL(url).hostname}.`, {
      hint: 'Try again later. The service may be temporarily unavailable.',
      details: `GET ${url} -> ${res.status}`,
    });
  }
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new NomaError('UPSTREAM_ERROR', `The download service returned invalid data from ${new URL(url).hostname}.`, {
      details: text.slice(0, 300),
    });
  }
}

export async function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  const res = await fetchWithRetry(url, { ...options, accept: options.accept ?? 'text/plain,*/*' });
  if (!res.ok) {
    throw new NomaError('UPSTREAM_ERROR', `The download service returned an error (HTTP ${res.status}).`, {
      details: `GET ${url} -> ${res.status}`,
    });
  }
  return res.text();
}

export interface DownloadOptions {
  checksumType?: ChecksumType;
  checksum?: string | null;
  onProgress?: (received: number, total: number | null) => void;
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
}

export interface DownloadResult {
  filePath: string;
  sizeBytes: number;
  checksum: string;
}

function hashAlgorithm(type: ChecksumType): 'md5' | 'sha1' | 'sha256' | 'sha512' {
  if (type === 'md5') return 'md5';
  if (type === 'sha256') return 'sha256';
  if (type === 'sha512') return 'sha512';
  return 'sha1';
}

function createHasher(type: ChecksumType | undefined) {
  if (!type || type === 'none') return null;
  return createHash(hashAlgorithm(type));
}

export async function hashFile(filePath: string, type: ChecksumType): Promise<string> {
  if (type === 'none') return '';
  const hash = createHash(hashAlgorithm(type));
  const handle = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

/**
 * Downloads a file over HTTPS to a temporary file, verifies its checksum when given and
 * atomically moves it to `destPath`. A failed download never corrupts an existing file.
 */
export async function downloadFile(url: string, destPath: string, options: DownloadOptions = {}): Promise<DownloadResult> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new NomaError('DOWNLOAD_FAILED', 'Refusing to download over an insecure connection.', {
      details: `Only https:// downloads are allowed: ${url}`,
    });
  }
  const { checksumType = 'none', checksum, onProgress, timeoutMs = 15 * 60_000, maxBytes = 2 * 1024 * 1024 * 1024, headers = {} } = options;
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part-${generateId()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let lastError: unknown = null;
  try {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await fetch(url, {
          headers: { 'User-Agent': USER_AGENT, ...headers },
          redirect: 'follow',
          signal: controller.signal,
        });
        break;
      } catch (e) {
        lastError = e;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (!res) {
      throw new NomaError('DOWNLOAD_FAILED', `Could not download ${parsed.pathname.split('/').pop() ?? 'the file'}.`, {
        hint: 'Check your internet connection and try again.',
        details: lastError instanceof Error ? lastError.message : String(lastError),
      });
    }
    if (!res.ok || !res.body) {
      throw new NomaError('DOWNLOAD_FAILED', `The download failed (HTTP ${res.status}).`, {
        hint: 'The download service may be busy. Try again in a moment.',
        details: `GET ${url} -> ${res.status}`,
      });
    }
    const headerSize = Number(res.headers.get('content-length'));
    const total = Number.isFinite(headerSize) && headerSize > 0 ? headerSize : null;
    if (total !== null && total > maxBytes) {
      throw new NomaError('DOWNLOAD_FAILED', 'The download is larger than the allowed size.');
    }
    const hasher = createHasher(checksumType);
    let received = 0;
    let lastReport = 0;
    const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
    nodeStream.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > maxBytes) controller.abort();
      hasher?.update(chunk);
      const now = Date.now();
      if (now - lastReport > 200) {
        lastReport = now;
        onProgress?.(received, total);
      }
    });
    await pipeline(nodeStream, createWriteStream(partPath));
    if (received > maxBytes) {
      throw new NomaError('DOWNLOAD_FAILED', 'The download is larger than the allowed size.');
    }
    const digest = hasher ? hasher.digest('hex') : '';
    if (checksum && checksumType !== 'none') {
      if (digest.toLowerCase() !== checksum.trim().toLowerCase()) {
        throw new NomaError('CHECKSUM_MISMATCH', 'The downloaded file did not match the expected checksum. The download was stopped to keep your server safe.', {
          hint: 'Try again. If it keeps failing, the download service may be having problems.',
          details: `Expected ${checksumType}: ${checksum}\nGot: ${digest}`,
        });
      }
    }
    await fs.rename(partPath, destPath);
    onProgress?.(received, total ?? received);
    return { filePath: destPath, sizeBytes: received, checksum: digest };
  } catch (e) {
    await fs.rm(partPath, { force: true }).catch(() => undefined);
    if (e instanceof NomaError) throw e;
    const message = e instanceof Error ? e.message : String(e);
    if (/abort/i.test(message)) {
      throw new NomaError('DOWNLOAD_FAILED', 'The download took too long and was stopped.', {
        hint: 'Check your internet connection and try again.',
        details: message,
      });
    }
    throw new NomaError('DOWNLOAD_FAILED', 'The download failed.', {
      hint: 'Check your internet connection and try again.',
      details: message,
    });
  } finally {
    clearTimeout(timer);
  }
}
