import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { selectBoreAsset, boreInstallPath } from '../src/connectivity/tunnel/bore-download';
import { BoreDownloadManager } from '../src/connectivity/tunnel/bore-download-manager';

describe('Bore download: select asset', () => {
  it('picks the v0.6.0-style asset name', () => {
    const release = {
      tag_name: 'v0.6.0',
      name: 'v0.6.0',
      assets: [
        { name: 'bore-v0.6.0-x86_64-pc-windows-msvc.zip', download_url: 'https://example.com/win.zip' },
        { name: 'bore-v0.6.0-x86_64-unknown-linux-musl.tar.gz', download_url: 'https://example.com/linux.tar.gz' },
      ],
    };
    const asset = selectBoreAsset(release);
    expect(asset).not.toBeNull();
    expect(asset!.name).toBe('bore-v0.6.0-x86_64-pc-windows-msvc.zip');
    expect(asset!.download_url).toBe('https://example.com/win.zip');
  });

  it('picks an asset whose name ends with x86_64-pc-windows-msvc.zip (case-insensitive)', () => {
    const release = {
      tag_name: 'v0.6.0',
      name: 'v0.6.0',
      assets: [
        { name: 'BORE-V0.6.0-X86_64-PC-WINDOWS-MSVC.ZIP', download_url: 'https://example.com/win.zip' },
      ],
    };
    const asset = selectBoreAsset(release);
    expect(asset).not.toBeNull();
    expect(asset!.download_url).toBe('https://example.com/win.zip');
  });

  it('falls back to windows-x86_64.zip for older releases', () => {
    const release = {
      tag_name: 'v0.5.0',
      name: 'v0.5.0',
      assets: [
        { name: 'windows-x86_64.zip', download_url: 'https://example.com/win.zip' },
        { name: 'linux-x86_64.zip', download_url: 'https://example.com/linux.zip' },
      ],
    };
    const asset = selectBoreAsset(release);
    expect(asset).not.toBeNull();
    expect(asset!.name).toBe('windows-x86_64.zip');
    expect(asset!.download_url).toBe('https://example.com/win.zip');
  });

  it('prefers the new naming when both are present', () => {
    const release = {
      tag_name: 'v0.6.0',
      name: 'v0.6.0',
      assets: [
        { name: 'windows-x86_64.zip', download_url: 'https://example.com/old.zip' },
        { name: 'bore-v0.6.0-x86_64-pc-windows-msvc.zip', download_url: 'https://example.com/new.zip' },
      ],
    };
    const asset = selectBoreAsset(release);
    expect(asset).not.toBeNull();
    expect(asset!.download_url).toBe('https://example.com/new.zip');
  });

  it('returns null when no windows asset present', () => {
    const release = {
      tag_name: 'v0.5.0',
      name: 'v0.5.0',
      assets: [{ name: 'linux-x86_64.zip', download_url: 'https://example.com/linux.zip' }],
    };
    expect(selectBoreAsset(release)).toBeNull();
  });

  it('returns null for empty assets', () => {
    const release = { tag_name: 'v0.5.0', name: 'v0.5.0', assets: [] };
    expect(selectBoreAsset(release)).toBeNull();
  });
});

describe('Bore install path', () => {
  it('builds path with bore.exe in app data folder', () => {
    const dataDir = 'C:\\\\Users\\\\test\\\\AppData\\\\Roaming\\\\NomaServerManager';
    const result = boreInstallPath(dataDir);
    expect(result).toContain('bore.exe');
    expect(result).toContain('NomaServerManager');
    expect(result.endsWith('bore.exe')).toBe(true);
  });
});

describe('Bore download state vs real file', () => {
  it('reports failed, not ready, when the downloaded file is gone', () => {
    const mgr = new BoreDownloadManager();
    (mgr as unknown as { state: string }).state = 'ready';
    (mgr as unknown as { info: unknown }).info = { version: '0.6.0', url: 'x', filePath: path.join(os.tmpdir(), `missing-bore-${Date.now()}.exe`), checksum: 'x' };
    const status = mgr.getStatus();
    expect(status.state).toBe('failed');
    expect(status.info).toBeNull();
    expect(status.error).toMatch(/Windows Security/i);
  });

  it('marks a ready client as failed when it cannot be run', () => {
    const file = path.join(os.tmpdir(), `bore-ready-${Date.now()}.exe`);
    fs.writeFileSync(file, 'placeholder');
    try {
      const mgr = new BoreDownloadManager();
      (mgr as unknown as { state: string }).state = 'ready';
      (mgr as unknown as { info: unknown }).info = { version: '0.6.0', url: 'x', filePath: file, checksum: 'x' };
      expect(mgr.getStatus().state).toBe('ready');
      const failed = mgr.markFailed('The Bore client could not be read or run (UNKNOWN). Windows Security or antivirus may have blocked bore.exe.');
      expect(failed.state).toBe('failed');
      expect(failed.error).toMatch(/Bore client could not be read or run/i);
      expect(failed.info).toBeNull();
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});