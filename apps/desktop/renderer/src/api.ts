import { useEffect, useRef, useCallback, useState } from 'react';
import type { NomaEvent } from '@noma/shared';

export class ApiError extends Error {
  readonly code: string;
  readonly hint: string | null;
  constructor(code: string, message: string, hint: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.hint = hint;
  }
}

export async function api<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
  if (!window.noma) {
    throw new ApiError('BRIDGE_MISSING', 'The desktop bridge is not available. Start the app with the Noma desktop launcher.', null);
  }
  const res = await window.noma.request(method, path, body, timeoutMs);
  if (!res.ok) throw new ApiError(res.error.code, res.error.message, res.error.hint);
  return res.data as T;
}

export const apiGet = <T,>(path: string, timeoutMs?: number): Promise<T> => api<T>('GET', path, undefined, timeoutMs);
export const apiPost = <T,>(path: string, body: unknown = {}, timeoutMs?: number): Promise<T> => api<T>('POST', path, body, timeoutMs);
export const apiPut = <T,>(path: string, body: unknown = {}, timeoutMs?: number): Promise<T> => api<T>('PUT', path, body, timeoutMs);
export const apiPatch = <T,>(path: string, body: unknown = {}, timeoutMs?: number): Promise<T> => api<T>('PATCH', path, body, timeoutMs);
export const apiDelete = <T,>(path: string, body?: unknown, timeoutMs?: number): Promise<T> => api<T>('DELETE', path, body, timeoutMs);

export function errorParts(e: unknown): { code: string; message: string; hint: string | null } {
  if (e instanceof ApiError) return { code: e.code, message: e.message, hint: e.hint };
  if (e instanceof Error) return { code: 'ERROR', message: e.message, hint: null };
  return { code: 'ERROR', message: String(e), hint: null };
}

export function errorText(e: unknown): string {
  const p = errorParts(e);
  return p.hint ? `${p.message} (${p.hint})` : p.message;
}

/** Subscribes to daemon events (server status, console lines, ...). */
export function onEvent(callback: (event: NomaEvent) => void): () => void {
  if (!window.noma?.onEvent) return () => undefined;
  return window.noma.onEvent((event) => {
    if (event && (event as { type?: string }).type !== 'hello') callback(event as NomaEvent);
  });
}

export function useNomaEvent(handler: (event: NomaEvent) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => onEvent((e) => ref.current(e)), []);
}

export interface LoadState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
  setData: (value: T | null | ((prev: T | null) => T | null)) => void;
}

/** Loads data with a function and keeps it in state; reload() refreshes it. */
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[], options: { pollMs?: number } = {}): LoadState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const aliveRef = useRef(true);

  const reload = useCallback(async () => {
    try {
      const value = await loaderRef.current();
      if (!aliveRef.current) return;
      setData(value);
      setError(null);
    } catch (e) {
      if (!aliveRef.current) return;
      setError(errorText(e));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    setLoading(true);
    void reload();
    return () => {
      aliveRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    if (!options.pollMs) return;
    const timer = setInterval(() => void reload(), options.pollMs);
    return () => clearInterval(timer);
  }, [options.pollMs, reload]);

  return { data, error, loading, reload, setData };
}
