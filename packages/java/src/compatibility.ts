import { parseVersion, type JavaCompatibility, type JavaCompatLevel } from '@noma/shared';

/**
 * Minecraft -> required Java major version.
 * The Mojang version metadata is the primary source (`javaVersion.majorVersion`).
 * This table is the fallback for server software and for versions without metadata.
 */
export function requiredJavaMajorFor(mcVersion: string): number {
  const parts = parseVersion(mcVersion).parts;
  const major = parts[0] ?? 1;
  const minor = parts[1] ?? 0;
  const patch = parts[2] ?? 0;
  if (major > 1) return 25; // 26.x+ (new Minecraft versioning) needs Java 25
  if (minor >= 20 && patch >= 5) return 21; // 1.20.5+
  if (minor >= 18) return 17; // 1.18 - 1.20.4
  if (minor === 17) return 16; // 1.17
  return 8; // 1.16.5 and older
}

/**
 * Which installed Java majors are known to work for a required major.
 * Running an old Minecraft server on a much newer Java breaks (removed APIs), so the
 * allowlist is intentionally narrow rather than "anything newer".
 */
const SUPPORTED_RUNTIME_MAJORS: Record<number, number[]> = {
  8: [8],
  16: [16, 17],
  17: [17, 21],
  21: [21, 25],
  25: [25],
};

export function supportedJavaMajors(requiredMajor: number): number[] {
  return SUPPORTED_RUNTIME_MAJORS[requiredMajor] ?? [requiredMajor];
}

export function evaluateJavaCompatibility(mcVersion: string | null, javaMajor: number | null, requiredOverride?: number | null): JavaCompatibility {
  const requiredMajor = requiredOverride ?? (mcVersion ? requiredJavaMajorFor(mcVersion) : null);
  if (requiredMajor === null) {
    return { requiredMajor: null, installedMajor: javaMajor, level: 'unknown', compatible: true, message: 'The required Java version is not known for this server.' };
  }
  if (javaMajor === null || javaMajor === 0) {
    return {
      requiredMajor,
      installedMajor: javaMajor,
      level: 'unknown',
      compatible: false,
      message: `This server needs Java ${requiredMajor}. No Java runtime is selected.`,
    };
  }
  const allowed = supportedJavaMajors(requiredMajor);
  if (allowed.includes(javaMajor)) {
    return {
      requiredMajor,
      installedMajor: javaMajor,
      level: 'compatible',
      compatible: true,
      message: `Java ${javaMajor} is compatible with this server.`,
    };
  }
  if (javaMajor >= requiredMajor) {
    const level: JavaCompatLevel = 'not_recommended';
    return {
      requiredMajor,
      installedMajor: javaMajor,
      level,
      compatible: false,
      message: `This server needs Java ${requiredMajor}. Java ${javaMajor} is newer and may not work with this Minecraft version.`,
    };
  }
  return {
    requiredMajor,
    installedMajor: javaMajor,
    level: 'incompatible',
    compatible: false,
    message: `This server requires Java ${requiredMajor}. You currently selected Java ${javaMajor}.`,
  };
}

/** Java major versions offered for download (LTS releases from Eclipse Adoptium). */
export const OFFERED_JAVA_MAJORS = [8, 17, 21, 25] as const;
