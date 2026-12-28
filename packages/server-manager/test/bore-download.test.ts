import { describe, expect, it } from 'vitest';
import { selectBoreAsset, boreInstallPath } from '../src/connectivity/tunnel/bore-download';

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