import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { NomaError, type JavaRuntime } from '@noma/shared';
import { parseJavaPropertiesOutput, parseJavaVersionString } from './parse';
import { supportedJavaMajors } from './compatibility';

const isWindows = process.platform === 'win32';

function javaExeName(): string {
  return isWindows ? 'java.exe' : 'java';
}

/** Runs the Java executable and parses its version, vendor and architecture. */
export async function inspectJava(javaPath: string, timeoutMs = 15_000): Promise<JavaRuntime> {
  if (typeof javaPath !== 'string' || javaPath.includes('\0') || javaPath.trim() === '') {
    throw new NomaError('JAVA_INVALID', 'The Java path is empty.', { hint: 'Select a Java executable (java or java.exe).' });
  }
  const resolved = path.resolve(javaPath.trim());
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    throw new NomaError('JAVA_NOT_FOUND', 'The selected Java executable was not found.', {
      hint: `Selected Java: ${resolved}`,
      details: resolved,
    });
  }
  if (!stat.isFile()) {
    throw new NomaError('JAVA_NOT_FOUND', 'The selected Java path is not a file.', { hint: `Selected Java: ${resolved}` });
  }
  const output = await runJavaVersion(resolved, timeoutMs);
  const info = parseJavaPropertiesOutput(output);
  if (!info.rawVersion || !info.major) {
    throw new NomaError('JAVA_INVALID', 'The selected file did not respond like a Java runtime.', {
      hint: `Selected Java: ${resolved}`,
      details: output.slice(0, 2000),
    });
  }
  return {
    path: resolved,
    version: info.version || info.rawVersion,
    major: info.major,
    vendor: info.vendor || 'Unknown',
    architecture: info.architecture || 'unknown',
    bits: info.bits ?? null,
    source: 'MANUAL',
  };
}

function runJavaVersion(javaPath: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const callback = (error: (Error & { code?: string | number | null }) | null, stdout?: string | Buffer, stderr?: string | Buffer) => {
        const combined = `${stdout ?? ''}\n${stderr ?? ''}`;
        if (combined.includes('java.version') || /version "/.test(combined)) {
          resolve(combined);
          return;
        }
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT') {
            reject(new NomaError('JAVA_NOT_FOUND', 'The selected Java executable was not found.', {
              hint: `Selected Java: ${javaPath}`,
              details: javaPath,
            }));
          } else if (code === 'EACCES' || code === 'EPERM') {
            reject(new NomaError('JAVA_INVALID', 'The selected Java file cannot be executed.', {
              hint: `Selected Java: ${javaPath}`,
            }));
          } else {
            reject(new NomaError('JAVA_INVALID', 'The selected Java runtime could not be started.', {
              hint: `Selected Java: ${javaPath}`,
              details: combined.slice(0, 1000) || error.message,
            }));
          }
          return;
        }
        reject(new NomaError('JAVA_INVALID', 'The selected file did not respond like a Java runtime.', {
          hint: `Selected Java: ${javaPath}`,
          details: combined.slice(0, 1000),
        }));
    };
    try {
      execFile(
        javaPath,
        ['-XshowSettings:properties', '-version'],
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' },
        callback,
      );
    } catch (e) {
      // Windows can throw synchronously for files that are not executable (EFTYPE, EACCES, ...).
      reject(new NomaError('JAVA_INVALID', 'The selected Java runtime could not be started.', {
        hint: `Selected Java: ${javaPath}`,
        details: e instanceof Error ? e.message : String(e),
      }));
    }
  });
}

/** Finds the real executable given a Java home directory or a path to java/javaw. */
export async function normalizeJavaPath(input: string): Promise<string | null> {
  const candidates: string[] = [];
  const resolved = path.resolve(input);
  const looksLikeDir = !/\.exe$/i.test(resolved) && !path.basename(resolved).startsWith('java');
  candidates.push(resolved);
  if (looksLikeDir) candidates.push(path.join(resolved, 'bin', javaExeName()));
  const base = path.basename(resolved).toLowerCase();
  if (base === 'javaw.exe' || base === 'javaw') candidates.push(path.join(path.dirname(resolved), 'java.exe'));
  for (const candidate of candidates) {
    try {
      const st = await fs.stat(candidate);
      if (st.isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

async function findJavaInDir(dir: string, depth: number): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && depth > 0) {
      found.push(...(await findJavaInDir(full, depth - 1)));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      const lower = entry.name.toLowerCase();
      if (lower === 'java.exe' || lower === 'java') {
        // Skip macOS bundle stub? No, those are the real launchers.
        found.push(full);
      }
    }
  }
  return found;
}

function commonJavaRoots(): Array<{ dir: string; depth: number }> {
  const home = os.homedir();
  if (isWindows) {
    const roots: Array<{ dir: string; depth: number }> = [];
    const programDirs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432].filter(Boolean) as string[];
    for (const pf of programDirs) {
      for (const vendor of ['Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'AdoptOpenJDK', 'Microsoft', 'Zulu', 'Amazon Corretto', 'BellSoft', 'BellSoft\\LibericaJDK', 'JetBrains\\JetBrains Runtime', 'Semeru', 'Temurin']) {
        roots.push({ dir: path.join(pf, vendor), depth: 3 });
      }
    }
    roots.push({ dir: path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Programs', 'Eclipse Adoptium'), depth: 3 });
    roots.push({ dir: path.join(home, '.jdks'), depth: 2 });
    roots.push({ dir: path.join(home, 'scoop', 'apps'), depth: 4 });
    return roots;
  }
  if (process.platform === 'darwin') {
    return [
      { dir: '/Library/Java/JavaVirtualMachines', depth: 4 },
      { dir: path.join(home, 'Library/Java/JavaVirtualMachines'), depth: 4 },
      { dir: '/opt/homebrew/opt', depth: 3 },
      { dir: '/usr/local/opt', depth: 3 },
      { dir: path.join(home, '.sdkman/candidates/java'), depth: 2 },
    ];
  }
  return [
    { dir: '/usr/lib/jvm', depth: 3 },
    { dir: '/usr/java', depth: 2 },
    { dir: '/opt', depth: 3 },
    { dir: path.join(home, '.sdkman/candidates/java'), depth: 2 },
    { dir: path.join(home, '.jdks'), depth: 2 },
    { dir: path.join(home, '.local/share/JetBrains'), depth: 3 },
  ];
}

async function fromPathEnv(): Promise<string | null> {
  const pathVar = process.env.PATH ?? process.env.Path ?? '';
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, javaExeName());
    try {
      const st = await fs.stat(candidate);
      if (st.isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

/**
 * Detects installed Java runtimes from PATH, JAVA_HOME, common install folders and the managed
 * runtime folder. Never throws for missing Java - it returns the runtimes that were found.
 */
export async function detectJavaRuntimes(extraDirs: string[] = []): Promise<JavaRuntime[]> {
  const candidates = new Map<string, JavaRuntime['source']>();
  const add = (p: string | null, source: JavaRuntime['source']) => {
    if (!p) return;
    const key = path.resolve(p);
    if (isWindows) {
      const lower = key.toLowerCase();
      if (!candidates.has(lower)) candidates.set(lower, source);
    } else if (!candidates.has(key)) {
      candidates.set(key, source);
    }
  };

  add(await fromPathEnv(), 'PATH');
  if (process.env.JAVA_HOME) {
    add(await normalizeJavaPath(process.env.JAVA_HOME), 'JAVA_HOME');
  }
  const roots = commonJavaRoots();
  for (const d of extraDirs) roots.push({ dir: d, depth: 3 });
  for (const root of roots) {
    const found = await findJavaInDir(root.dir, root.depth);
    for (const f of found) add(f, 'SCAN');
  }

  const runtimes: JavaRuntime[] = [];
  const seenVersions = new Set<string>();
  for (const [p, source] of candidates) {
    try {
      const rt = await inspectJava(p);
      rt.source = source;
      const dedupeKey = `${rt.path.toLowerCase()}|${rt.version}`;
      if (seenVersions.has(dedupeKey)) continue;
      seenVersions.add(dedupeKey);
      runtimes.push(rt);
    } catch {
      // Ignore broken Java installations during automatic detection.
    }
  }
  const maj = (r: JavaRuntime) => r.major;
  runtimes.sort((a, b) => maj(b) - maj(a) || a.path.localeCompare(b.path));
  return runtimes;
}

/** Returns the best runtime for a required Java major, or null. */
export function pickRuntimeFor(runtimes: JavaRuntime[], requiredMajor: number): JavaRuntime | null {
  const exact = runtimes.find((r) => r.major === requiredMajor);
  if (exact) return exact;
  const allowed = supportedJavaMajors(requiredMajor);
  return runtimes.find((r) => allowed.includes(r.major)) ?? null;
}


export { parseJavaVersionString };
