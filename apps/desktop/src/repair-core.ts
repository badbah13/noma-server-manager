import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  GITHUB_RELEASES_API,
  REPAIR_DOWNLOAD_FAILED_MESSAGE,
  REPAIR_LOOKUP_FAILED_MESSAGE,
  REPAIR_NO_INSTALLER_MESSAGE,
  REPAIR_NO_RELEASE_MESSAGE,
  REPAIR_REFUSED_DATA_MESSAGE,
  isInsideUserData,
  isTrustedReleaseUrl,
  selectReleaseForVersion,
  type AppUpdateInfo,
} from '@noma/shared';

const MAX_INSTALLER_BYTES = 512 * 1024 * 1024;

export class RepairError extends Error {
  readonly notFound: boolean;
  constructor(message: string, notFound = false) {
    super(message);
    this.name = 'RepairError';
    this.notFound = notFound;
  }
}

/** Finds the GitHub release with the exact installed version and its Windows Setup exe. */
export async function findRepairRelease(currentVersion: string, fetchImpl: typeof fetch = fetch): Promise<AppUpdateInfo> {
  let res: Response;
  try {
    res = await fetchImpl(GITHUB_RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Noma-Server-Manager/${currentVersion}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new RepairError(REPAIR_LOOKUP_FAILED_MESSAGE);
  }
  if (!res.ok) {
    throw new RepairError(`Could not reach GitHub to find version ${currentVersion} (GitHub returned ${res.status}). Check your internet connection and try again.`);
  }
  let releases: unknown;
  try {
    releases = await res.json();
  } catch {
    throw new RepairError(REPAIR_LOOKUP_FAILED_MESSAGE);
  }
  const release = selectReleaseForVersion(releases, currentVersion);
  if (!release) throw new RepairError(REPAIR_NO_RELEASE_MESSAGE(currentVersion), true);
  if (!release.downloadUrl) throw new RepairError(REPAIR_NO_INSTALLER_MESSAGE(currentVersion), true);
  return release;
}

export interface DownloadInstallerOptions {
  url: string;
  destPath: string;
  /** User data folder. The download destination must never be inside it. */
  dataDir: string;
  expectedBytes?: number | null;
  fetchImpl?: typeof fetch;
  onProgress?: (percent: number | null, receivedBytes: number, totalBytes: number | null) => void;
  maxBytes?: number;
  timeoutMs?: number;
}

/**
 * Downloads the GitHub Setup exe to the repair staging folder. Progress is reported by percent.
 * The destination is checked against the user data folder before any byte is written.
 */
export async function downloadInstaller(opts: DownloadInstallerOptions): Promise<{ bytes: number }> {
  if (!isTrustedReleaseUrl(opts.url)) {
    throw new RepairError('Noma refused to download from an address that is not GitHub.');
  }
  if (!path.isAbsolute(opts.destPath)) {
    throw new RepairError('The repair download folder is not valid.');
  }
  if (isInsideUserData(opts.dataDir, opts.destPath)) {
    throw new RepairError(REPAIR_REFUSED_DATA_MESSAGE);
  }
  await fsp.mkdir(path.dirname(opts.destPath), { recursive: true });
  const fetchImpl = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(opts.url, {
      headers: { Accept: 'application/octet-stream', 'User-Agent': 'Noma-Server-Manager' },
      redirect: 'follow',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10 * 60_000),
    });
  } catch {
    throw new RepairError(REPAIR_DOWNLOAD_FAILED_MESSAGE);
  }
  if (!res.ok || !res.body) {
    throw new RepairError(`${REPAIR_DOWNLOAD_FAILED_MESSAGE} (GitHub returned ${res.status}.)`);
  }
  const headerTotal = Number(res.headers.get('content-length'));
  const expectedTotal = typeof opts.expectedBytes === 'number' && opts.expectedBytes > 0 ? opts.expectedBytes : null;
  const total = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : expectedTotal;
  const limit = Math.min(opts.maxBytes ?? MAX_INSTALLER_BYTES, MAX_INSTALLER_BYTES);
  if (total !== null && total > limit) {
    throw new RepairError('The installer file from GitHub is larger than expected. Noma did not download it.');
  }

  const tmpPath = `${opts.destPath}.part`;
  const file = fs.createWriteStream(tmpPath);
  let fileError: Error | null = null;
  file.on('error', (err) => {
    fileError = err;
  });
  let received = 0;
  let lastPercent = -1;
  const report = (force = false) => {
    const percent = total ? Math.min(100, Math.floor((received / total) * 100)) : null;
    if (force || percent === null || percent !== lastPercent) {
      if (percent !== null) lastPercent = percent;
      opts.onProgress?.(percent, received, total);
    }
  };

  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (fileError) throw fileError;
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      received += value.byteLength;
      if (received > limit) {
        throw new RepairError('The installer file from GitHub is larger than expected. Noma did not download it.');
      }
      const ok = file.write(Buffer.from(value));
      if (!ok) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onError = (err: Error) => {
            cleanup();
            reject(err);
          };
          const cleanup = () => {
            file.off('drain', onDrain);
            file.off('error', onError);
          };
          file.once('drain', onDrain);
          file.once('error', onError);
        });
      }
      report();
    }
    await new Promise<void>((resolve, reject) => {
      file.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
  } catch (e) {
    file.destroy();
    await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
    if (e instanceof RepairError) throw e;
    throw new RepairError('Noma could not save the installer on this computer. Check free disk space and try again.');
  }

  try {
    if (received === 0) throw new RepairError('The downloaded installer file is empty. Try again.');
    if (total !== null && received !== total) {
      throw new RepairError('The installer download was incomplete. Try again.');
    }
    const handle = await fsp.open(tmpPath, 'r');
    try {
      const header = Buffer.alloc(2);
      const resHeader = await handle.read(header, 0, 2, 0);
      if (resHeader.bytesRead < 2 || header.toString('latin1') !== 'MZ') {
        throw new RepairError('The downloaded file is not a Windows installer. Try again.');
      }
    } finally {
      await handle.close();
    }
    report(true);
    await fsp.rm(opts.destPath, { force: true }).catch(() => undefined);
    await fsp.rename(tmpPath, opts.destPath);
    return { bytes: received };
  } catch (e) {
    await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
    throw e instanceof RepairError ? e : new RepairError('Noma could not save the installer on this computer. Check free disk space and try again.');
  }
}
