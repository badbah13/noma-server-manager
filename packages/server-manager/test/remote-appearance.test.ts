import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ServerManager } from '../src/server-manager';
import { startRemoteServer, type RemoteServerHandle } from '../src/remote-server';
import { createTempDir, getFreePort, repoRoot } from './helpers';

const wasmPath = path.join(repoRoot, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
const PASSCODE = '135790';

const CUSTOM = {
  id: 'custom-1',
  name: 'Ocean',
  colors: {
    background: '#0a2233',
    panel: '#123047',
    text: '#e8f4ff',
    accent: '#22d3ee',
    border: '#1e4a66',
    success: '#34d399',
    warning: '#fbbf24',
    error: '#f87171',
  },
};

describe('Remote appearance endpoint', () => {
  let manager: ServerManager;
  let handle: RemoteServerHandle;
  let dataDir: string;
  let url: string;

  async function post(pathname: string, body: Record<string, unknown>) {
    const res = await fetch(`${url}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  }

  beforeAll(async () => {
    dataDir = await createTempDir('noma-appearance-');
    manager = await ServerManager.create({
      dataDir,
      wasmPath,
      skipScheduler: true,
      appVersion: 'test',
      externalAccess: { autoRefreshPublicIp: false },
    });
    manager.updateSettings({
      remoteEnabled: true,
      remotePasscode: PASSCODE,
      followSystemTheme: false,
      theme: 'dark',
      accentColor: 'copper',
    });
    const port = await getFreePort();
    handle = await startRemoteServer(manager, { host: '127.0.0.1', port });
    url = handle.url;
  });

  afterAll(async () => {
    await handle?.close();
    await manager?.shutdown();
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('rejects a wrong passcode', async () => {
    const res = await post('/remote/appearance', { passcode: '000000' });
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('WRONG_PASSCODE');
  });

  it('returns the active built-in theme colors and mode', async () => {
    const res = await post('/remote/appearance', { passcode: PASSCODE });
    expect(res.status).toBe(200);
    expect(res.json.mode).toBe('dark');
    expect(res.json.dark).toBe(true);
    expect(res.json.theme).toBe('dark');
    expect(res.json.accent).toBe('copper');
    expect(res.json.colors.background).toBe('#0f1211');
    expect(res.json.colors.primary).toBe('#d08a4a');
    expect(res.json.colors.text).toBe('#e7eae5');
    expect(res.json.customThemes).toEqual([]);
  });

  it('accepts a session token and follows a theme and accent change', async () => {
    const verify = await post('/remote/verify', { passcode: PASSCODE });
    const token = verify.json.token as string;
    expect(token).toHaveLength(64);

    manager.updateSettings({ theme: 'light', accentColor: 'blue' });
    const res = await post('/remote/appearance', { token });
    expect(res.status).toBe(200);
    expect(res.json.mode).toBe('light');
    expect(res.json.dark).toBe(false);
    expect(res.json.theme).toBe('light');
    expect(res.json.accent).toBe('blue');
    expect(res.json.colors.background).toBe('#f6f4f0');
    expect(res.json.colors.primary).toBe('#3b82f6');
    expect(res.json.colors.text).toBe('#1f1a14');

    const expired = await post('/remote/appearance', { token: 'a'.repeat(64) });
    expect(expired.status).toBe(401);
    expect(expired.json.error.code).toBe('SESSION_EXPIRED');
  });

  it('returns custom themes and applies the active custom theme', async () => {
    manager.updateSettings({ customThemes: [CUSTOM], activeCustomThemeId: CUSTOM.id });
    const res = await post('/remote/appearance', { passcode: PASSCODE });
    expect(res.status).toBe(200);
    expect(res.json.activeCustomThemeId).toBe(CUSTOM.id);
    expect(res.json.activeCustomTheme.name).toBe('Ocean');
    expect(res.json.colors.background).toBe('#0a2233');
    expect(res.json.colors.surface).toBe('#123047');
    expect(res.json.colors.text).toBe('#e8f4ff');
    expect(res.json.colors.primary).toBe('#22d3ee');
    expect(res.json.colors.success).toBe('#34d399');
    expect(res.json.colors.warn).toBe('#fbbf24');
    expect(res.json.colors.error).toBe('#f87171');
    expect(res.json.dark).toBe(true);
    expect(res.json.customThemes).toHaveLength(1);
    expect(res.json.customThemes[0].id).toBe(CUSTOM.id);
  });

  it('falls back to the built-in theme when the custom theme is removed', async () => {
    manager.updateSettings({ customThemes: [], activeCustomThemeId: null });
    const res = await post('/remote/appearance', { passcode: PASSCODE });
    expect(res.status).toBe(200);
    expect(res.json.activeCustomThemeId).toBeNull();
    expect(res.json.activeCustomTheme).toBeNull();
    expect(res.json.colors.background).toBe('#f6f4f0');
    expect(res.json.customThemes).toEqual([]);
  });
});
