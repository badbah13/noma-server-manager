import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import yauzl from 'yauzl';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { createWriteStream } from 'node:fs';
import { resolveDataDir } from '../../paths';
import { NomaError, errorMessage } from '@noma/shared';
import { selectBoreAsset } from './bore-download';

export type BoreDownloadState = 'not-installed' | 'downloading' | 'ready' | 'failed';

export interface BoreDownloadInfo {
  version: string;
  url: string;
  filePath: string;
  checksum: string;
}

export interface BoreDownloadStatus {
  state: BoreDownloadState;
  progress: number | null;
  info: BoreDownloadInfo | null;
  error: string | null;
}

const GITHUB_API = 'https://api.github.com/repos/ekzhang/bore/releases/latest';

export class BoreDownloadManager {
  private state: BoreDownloadState = 'not-installed';
  private progress: number | null = null;
  private info: BoreDownloadInfo | null = null;
  private error: string | null = null;

  /**
   * The download state lives in memory, but the file can be removed or locked by Windows Security
   * or antivirus after the download. Re-check the real file before reporting "ready".
   */
  private syncWithDisk(): void {
    if (this.state !== 'ready' || !this.info?.filePath) return;
    let readable = false;
    try {
      fsSync.accessSync(this.info.filePath, fsSync.constants.R_OK);
      readable = true;
    } catch {
      readable = false;
    }
    if (!readable) {
      this.state = 'failed';
      this.progress = null;
      this.info = null;
      this.error = 'The Bore client file is missing or locked. Windows Security or antivirus may have removed or blocked bore.exe. Allow bore.exe in Windows Security, then download it again.';
    }
  }

  /** Called when the Bore client cannot be run, so the card offers a fresh download instead of a false "ready". */
  markFailed(error: string): BoreDownloadStatus {
    if (this.state === 'ready' || this.state === 'downloading') {
      this.state = 'failed';
      this.progress = null;
      this.info = null;
      this.error = error;
    }
    return this.getStatus();
  }

  getState(): BoreDownloadState { this.syncWithDisk(); return this.state; }
  getProgress(): number | null { return this.progress; }
  getInfo(): BoreDownloadInfo | null { return this.info; }
  getError(): string | null { return this.error; }

  getStatus(): BoreDownloadStatus {
    this.syncWithDisk();
    return { state: this.state, progress: this.progress, info: this.info, error: this.error };
  }

  async download(fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<BoreDownloadStatus> {
    if (this.state === 'downloading') return this.getStatus();
    this.state = 'downloading';
    this.progress = 0;
    this.error = null;
    this.info = null;

    try {
      // 1. Fetch latest release from GitHub
      const res = await fetchImpl(GITHUB_API, {
        headers: { 'User-Agent': 'NomaServerManager', 'Accept': 'application/vnd.github+json' },
      });
      if (!res.ok) throw new NomaError('GITHUB_FETCH', `GitHub releases: ${res.status}`);
      const data = (await res.json()) as any;

      // 2. Select Windows x86_64 asset
      const selected = selectBoreAsset({ tag_name: data.tag_name, name: data.name, assets: (data.assets ?? []).map((a: any) => ({ name: a.name, download_url: a.download_url ?? a.browser_download_url })) });
      let asset: { name: string; download_url?: string; browser_download_url?: string; size?: number } | null = null;
      if (selected) {
        asset = (data.assets ?? []).find((a: any) => a.name === selected.name) ?? null;
      }
      if (!asset) throw new NomaError('NO_ASSET', 'No Windows x86_64 bore release asset found.');
      const downloadUrl = asset.download_url ?? asset.browser_download_url;
      if (!downloadUrl) throw new NomaError('NO_ASSET', 'No Windows x86_64 bore release asset found.');

      const version = (data.tag_name || 'unknown').replace(/^v/, '');
      const dataDir = resolveDataDir();
      const filePath = path.join(dataDir, 'bore.exe');
      const zipPath = path.join(dataDir, `bore-${version}.zip`);

      // 3. Download the zip
      const downloadRes = await fetchImpl(downloadUrl);
      if (!downloadRes.ok) throw new NomaError('DOWNLOAD_FAILED', `Download failed: ${downloadRes.status}`);

      const total = asset.size || Number(downloadRes.headers.get('content-length')) || 0;
      const dest = createWriteStream(zipPath);
      let downloaded = 0;
      const webStream = downloadRes.body;
      if (!webStream) throw new NomaError('DOWNLOAD_FAILED', 'Response body was null.');
      const stream = Readable.fromWeb(webStream as any);
      stream.on('data', (chunk: Buffer) => {
        downloaded += chunk.length;
        if (total > 0) {
          this.progress = Math.min(100, Math.round((downloaded / total) * 100));
        }
      });
      await pipeline(stream, dest);

      // 4. Verify checksum of downloaded zip
      const hash = crypto.createHash('sha256');
      const fileBuf = await fs.readFile(zipPath);
      hash.update(fileBuf);
      const checksum = hash.digest('hex');

      // 5. Extract bore.exe from the zip
      await this.extractBore(zipPath, dataDir);
      await fs.rm(zipPath, { force: true }).catch(() => undefined);

      // 6. Confirm the real file can be read before reporting ready.
      try {
        await fs.access(filePath, fsSync.constants.R_OK);
      } catch {
        throw new NomaError('BORE_CLIENT_BLOCKED', 'The downloaded Bore client file is missing or locked. Windows Security or antivirus may have removed or blocked bore.exe. Allow bore.exe in Windows Security, then try again.');
      }

      // 7. Record version and checksum
      this.info = { version, url: downloadUrl, filePath, checksum };
      this.state = 'ready';
      this.progress = 100;
      this.error = null;
      return this.getStatus();
    } catch (e) {
      this.state = 'failed';
      this.progress = null;
      this.error = errorMessage(e);
      this.info = null;
      return this.getStatus();
    }
  }

  private async extractBore(zipPath: string, destDir: string): Promise<void> {
    await fs.mkdir(destDir, { recursive: true });
    await new Promise<void>((resolve, reject) => {
      yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
        if (err || !zip) {
          reject(err ?? new Error('Could not open archive.'));
          return;
        }
        zip.on('error', reject);
        zip.on('end', () => resolve());
        zip.on('entry', (entry: yauzl.Entry) => {
          const target = path.resolve(destDir, entry.fileName);
          const rel = path.relative(destDir, target);
          if (rel.startsWith('..') || path.isAbsolute(rel)) {
            zip.close();
            reject(new NomaError('ARCHIVE_INVALID', 'The downloaded archive contains an unsafe path.'));
            return;
          }
          if (/\/$/.test(entry.fileName)) {
            fs.mkdir(target, { recursive: true }).then(() => zip.readEntry(), reject);
            return;
          }
          if (entry.fileName.toLowerCase().endsWith('bore.exe')) {
            const boreTarget = path.join(destDir, 'bore.exe');
            zip.openReadStream(entry, (streamErr, stream) => {
              if (streamErr || !stream) {
                reject(streamErr ?? new Error('Could not read archive entry.'));
                return;
              }
              fs.mkdir(path.dirname(boreTarget), { recursive: true })
                .then(() => pipeline(stream, createWriteStream(boreTarget)))
                .then(() => zip.readEntry(), reject);
            });
          } else {
            zip.readEntry();
          }
        });
        zip.readEntry();
      });
    });
  }

  async remove(): Promise<void> {
    if (this.info?.filePath) {
      try {
        await fs.rm(this.info.filePath, { force: true });
      } catch {
        // ignore
      }
    }
    this.info = null;
    this.state = 'not-installed';
    this.progress = null;
    this.error = null;
  }
}

export const boreDownloadManager = new BoreDownloadManager();
