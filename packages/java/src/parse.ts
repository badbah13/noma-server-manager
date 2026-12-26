/** Parsers for Java version output (kept dependency-free so they can be unit tested). */

export interface JavaVersionInfo {
  version: string;
  major: number;
  vendor: string;
  architecture: string;
  bits: number | null;
}

/**
 * Parses the output of `java -XshowSettings:properties -version`.
 * Example stderr lines:
 *   java.version = 21.0.5
 *   java.vendor = Eclipse Adoptium
 *   os.arch = amd64
 */
export function parseJavaPropertiesOutput(output: string): Partial<JavaVersionInfo> & { rawVersion: string | null } {
  const props = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_.]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) props.set(m[1]!, m[2]!);
  }
  let rawVersion = props.get('java.version') ?? null;
  if (!rawVersion) {
    // Fallback: openjdk version "21.0.5" 2025-10-21 LTS
    const m = /version "([^"]+)"/.exec(output);
    if (m) rawVersion = m[1]!;
  }
  const vendor = props.get('java.vendor') ?? extractVendor(output);
  const osArch = props.get('os.arch') ?? null;
  const parsed = rawVersion ? parseJavaVersionString(rawVersion) : null;
  const bits = osArch ? archBits(osArch) : extractBits(output);
  return {
    rawVersion,
    version: parsed?.version ?? rawVersion ?? '',
    major: parsed?.major ?? 0,
    vendor: vendor ?? 'Unknown',
    architecture: osArch ?? (bits === 64 ? 'x64' : bits === 32 ? 'x86' : 'unknown'),
    bits,
  };
}

export function extractVendor(output: string): string | null {
  if (/Temurin|Adoptium/i.test(output)) return 'Eclipse Adoptium';
  if (/Microsoft/i.test(output)) return 'Microsoft';
  if (/Zulu/i.test(output)) return 'Azul Zulu';
  if (/Corretto/i.test(output)) return 'Amazon Corretto';
  if (/GraalVM/i.test(output)) return 'Oracle GraalVM';
  if (/Oracle/i.test(output)) return 'Oracle';
  if (/OpenJDK/i.test(output)) return 'OpenJDK';
  return null;
}

/** "1.8.0_392" -> major 8, "25.0.1" -> 25, "21-ea" -> 21. */
export function parseJavaVersionString(raw: string): { version: string; major: number } {
  const cleaned = raw.trim().replace(/^"|"$/g, '');
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:_(\d+))?/.exec(cleaned);
  if (!m) return { version: cleaned, major: 0 };
  const first = Number(m[1]);
  if (first === 1 && m[2] !== undefined) {
    return { version: cleaned, major: Number(m[2]) };
  }
  return { version: cleaned, major: first };
}

export function archBits(arch: string): number | null {
  const a = arch.toLowerCase();
  if (['amd64', 'x86_64', 'x64', 'aarch64', 'arm64'].includes(a)) return 64;
  if (['x86', 'i386', 'i686'].includes(a)) return 32;
  if (a.includes('64')) return 64;
  return null;
}

export function extractBits(output: string): number | null {
  if (/64-Bit/i.test(output)) return 64;
  if (/32-Bit/i.test(output)) return 32;
  return null;
}

/** Maps an os.arch value to the Adoptium API architecture parameter. */
export function adoptiumArch(arch: string, platform: NodeJS.Platform): string {
  const a = arch.toLowerCase();
  if (platform === 'darwin') return a === 'arm64' || a === 'aarch64' ? 'aarch64' : 'x64';
  if (platform === 'win32') return 'x64';
  if (['arm64', 'aarch64'].includes(a)) return 'aarch64';
  if (['x86', 'i386', 'i686'].includes(a)) return 'x32';
  return 'x64';
}

export function adoptiumOs(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'mac';
  return 'linux';
}
