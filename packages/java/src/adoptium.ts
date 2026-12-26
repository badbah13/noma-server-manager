import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import * as tar from 'tar';
import { NomaError, type JavaRuntime } from '@noma/shared';
import { adoptiumArch, adoptiumOs } from './parse';
import { inspectJava } from './detect';

const API = 'https://api.adoptium.net/v3';

export interface TemurinAsset {
  releaseName: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  url: string;
  major: number;
}

/** Looks up the latest Eclipse Temurin JRE build for the current OS and architecture. */
export async function getTemurinAsset(major: number): Promise<TemurinAsset> {
  if (!Number.isInteger(major) || major < 8 || major > 40) {
    throw new NomaError('INVALID_INPUT', 'That Java version is not available for download.');
  }
  const osName = adoptiumOs(process.platform);
  const arch = adoptiumArch(process.arch, process.platform);
  const url = `${API}/assets/latest/${major}/hotspot?os=${osName}&architecture=${arch}&image_type=jre`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'NomaServerManager/1.0' } });
  } catch (e) {
    throw new NomaError('UPSTREAM_ERROR', 'Could not reach the Eclipse Adoptium download service.', {
      hint: 'Check your internet connection and try again.',
      details: e instanceof Error ? e.message : String(e),
    });
  }
  if (!res.ok) {
    throw new NomaError('UPSTREAM_ERROR', `Eclipse Adoptium did not return a Java ${major} build (HTTP ${res.status}).`, {
      hint: 'Try another Java version or install Java manually.',
    });
  }
  const json = (await res.json()) as Array<{
    release_name?: string;
    binary?: { package?: { name?: string; size?: number; checksum?: string; link?: string } };
  }>;
  const first = json[0]?.binary?.package;
  if (!first?.link || !first.name || !first.checksum) {
    throw new NomaError('UPSTREAM_ERROR', `No Java ${major} download was found for ${osName}/${arch}.`, {
      hint: 'Install Java manually from adoptium.net and select it in Settings.',
    });
  }
  return {
    releaseName: json[0]?.release_name ?? `Java ${major}`,
    fileName: first.name,
    sizeBytes: first.size ?? 0,
    sha256: first.checksum,
    url: first.link,
    major,
  };
}

async function sha256File(file: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256');
  const handle = await fs.open(file, 'r');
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

async function extractZip(zipFile: string, destDir: string): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    yauzl.open(zipFile, { lazyEntries: true, autoClose: true }, (err, zip) => {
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
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            reject(streamErr ?? new Error('Could not read archive entry.'));
            return;
          }
          fs.mkdir(path.dirname(target), { recursive: true })
            .then(() => pipeline(stream, createWriteStream(target)))
            .then(() => zip.readEntry(), reject);
        });
      });
      zip.readEntry();
    });
  });
}

async function findJavaHome(dir: string): Promise<string | null> {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const root = path.join(dir, entry.name);
    const direct = path.join(root, 'bin', exe);
    try {
      await fs.access(direct);
      return root;
    } catch {
      // macOS bundle: Contents/Home/bin/java
      const bundle = path.join(root, 'Contents', 'Home', 'bin', exe);
      try {
        await fs.access(bundle);
        return path.join(root, 'Contents', 'Home');
      } catch {
        const nested = await findJavaHome(root);
        if (nested) return nested;
      }
    }
  }
  return null;
}

/**
 * Downloads and installs an Eclipse Temurin JRE into `runtimesDir/temurin-<major>`.
 * The archive checksum from the Adoptium API is verified before extraction.
 */
export async function installTemurinRuntime(
  major: number,
  runtimesDir: string,
  onProgress?: (percent: number | null, message: string) => void,
): Promise<JavaRuntime> {
  const asset = await getTemurinAsset(major);
  await fs.mkdir(runtimesDir, { recursive: true });
  const finalDir = path.join(runtimesDir, `temurin-${major}`);
  const tmpDir = path.join(runtimesDir, `.tmp-temurin-${major}-${process.pid}-${Date.now()}`);
  const archivePath = path.join(tmpDir, asset.fileName);
  await fs.mkdir(tmpDir, { recursive: true });
  try {
    onProgress?.(0, `Downloading ${asset.releaseName}...`);
    const res = await fetch(asset.url, { redirect: 'follow', headers: { 'User-Agent': 'NomaServerManager/1.0' } });
    if (!res.ok || !res.body) {
      throw new NomaError('DOWNLOAD_FAILED', `The Java ${major} download failed (HTTP ${res.status}).`, {
        hint: 'Check your internet connection and try again.',
      });
    }
    let received = 0;
    let lastReport = 0;
    const total = Number(res.headers.get('content-length')) || asset.sizeBytes;
    const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
    nodeStream.on('data', (chunk: Buffer) => {
      received += chunk.length;
      const now = Date.now();
      if (now - lastReport > 250) {
        lastReport = now;
        onProgress?.(total ? Math.min(99, Math.round((received / total) * 100)) : null, `Downloading ${asset.releaseName}...`);
      }
    });
    await pipeline(nodeStream, createWriteStream(archivePath));
    onProgress?.(null, 'Verifying download...');
    const actual = await sha256File(archivePath);
    if (actual.toLowerCase() !== asset.sha256.toLowerCase()) {
      throw new NomaError('CHECKSUM_MISMATCH', 'The Java download was damaged or did not match the expected checksum.', {
        hint: 'Try the download again.',
      });
    }
    onProgress?.(null, 'Extracting Java runtime...');
    const extractDir = path.join(tmpDir, 'extract');
    if (asset.fileName.endsWith('.zip')) {
      await extractZip(archivePath, extractDir);
    } else {
      await fs.mkdir(extractDir, { recursive: true });
      await tar.x({ file: archivePath, cwd: extractDir, strict: true });
    }
    const javaHome = await findJavaHome(extractDir);
    if (!javaHome) throw new NomaError('INSTALL_FAILED', 'The downloaded Java archive did not contain a Java runtime.');
    const exe = path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    const runtime = await inspectJava(exe);
    await fs.rm(finalDir, { recursive: true, force: true });
    await fs.rename(extractDir, finalDir);
    runtime.path = path.join(finalDir, path.relative(extractDir, exe));
    runtime.source = 'DOWNLOADED';
    if (runtime.major !== major) {
      throw new NomaError('INSTALL_FAILED', `The downloaded runtime reported Java ${runtime.major}, expected Java ${major}.`);
    }
    onProgress?.(100, `Java ${runtime.major} installed.`);
    return runtime;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function tempoDownloadDir(): string {
  return path.join(os.tmpdir(), 'noma-downloads');
}
