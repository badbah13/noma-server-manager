/** Version helpers shared by Minecraft installers, Java compatibility and mod/plugin checks. */

export interface ParsedVersion {
  parts: number[];
  suffix: string;
}

export function parseVersion(version: string): ParsedVersion {
  const clean = version.trim().replace(/^v/i, '');
  const match = /^(\d+(?:\.\d+)*)(.*)$/.exec(clean);
  if (!match) return { parts: [0], suffix: clean.toLowerCase() };
  return {
    parts: match[1]!.split('.').map((n) => Number(n)),
    suffix: (match[2] ?? '').toLowerCase(),
  };
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const da = pa.parts[i] ?? 0;
    const db = pb.parts[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  // Release without suffix sorts after pre-releases (e.g. 1.21 < 1.21-pre1? MC uses -pre, -rc).
  const sa = pa.suffix;
  const sb = pb.suffix;
  if (sa === sb) return 0;
  if (sa === '') return 1;
  if (sb === '') return -1;
  return sa < sb ? -1 : 1;
}

/** Major.minor of a Minecraft version ("1.21.4" -> "1.21", "26.1.2" -> "26.1"). */
export function majorMinor(version: string): string {
  const parts = parseVersion(version).parts;
  if (parts[0] === 1) return `1.${parts[1] ?? 0}`;
  return String(parts[0]);
}

/**
 * Evaluates common version predicates used by Fabric and Maven version ranges.
 * Supported: "*", "1.21.4", "1.21.x", ">=1.21", "<=1.21", ">1.21", "<1.21", "=1.21", "~1.21.4", "^1.21",
 * space separated AND groups, and Maven ranges like "[1.20.1,1.21)".
 */
export function versionSatisfies(version: string, predicate: string): boolean | null {
  const raw = predicate.trim();
  if (raw === '' || raw === '*') return true;
  try {
    if (raw.startsWith('[') || raw.startsWith('(')) {
      // Maven range, possibly with union via commas inside brackets.
      return mavenRangeSatisfies(version, raw);
    }
    return raw.split(/\s+/).every((token) => singlePredicate(version, token));
  } catch {
    return null;
  }
}

function mavenRangeSatisfies(version: string, raw: string): boolean {
  // Multiple ranges can be separated by "]," style unions; handle the common single range and unions.
  const ranges = raw.match(/[\[(][^\])]*[\])]/g);
  if (!ranges) return false;
  for (const r of ranges) {
    const openInc = r.startsWith('[');
    const closeInc = r.endsWith(']');
    const body = r.slice(1, -1).trim();
    if (body === '') return true;
    const [loRaw, hiRaw] = body.split(',').map((s) => s.trim());
    if (body.includes(',')) {
      let ok = true;
      if (loRaw) {
        const c = compareVersions(version, loRaw);
        ok &&= openInc ? c >= 0 : c > 0;
      }
      if (hiRaw) {
        const c = compareVersions(version, hiRaw);
        ok &&= closeInc ? c <= 0 : c < 0;
      }
      if (ok) return true;
    } else {
      if (compareVersions(version, body) === 0) return true;
    }
  }
  return false;
}

function normalizeToken(token: string): string {
  return token.replace(/\*/g, '').replace(/\.x$/i, '');
}

function singlePredicate(version: string, token: string): boolean {
  const m = /^(>=|<=|>|<|=|~|\^)?(.+)$/.exec(token);
  if (!m) return false;
  const op = m[1] ?? '';
  const target = m[2]!.trim();
  if (target === 'x' || target === 'X' || target === '*') return true;
  const wildcard = target.includes('x') || target.includes('X') || target.includes('*');
  if (wildcard) {
    const prefixParts = normalizeToken(target).split('.').filter((p) => p !== '');
    const vParts = parseVersion(version).parts;
    for (let i = 0; i < prefixParts.length; i++) {
      if (Number(prefixParts[i]) !== (vParts[i] ?? 0)) return false;
    }
    return true;
  }
  const cmp = compareVersions(version, target);
  switch (op) {
    case '>=': return cmp >= 0;
    case '<=': return cmp <= 0;
    case '>': return cmp > 0;
    case '<': return cmp < 0;
    case '=': return cmp === 0;
    case '~': {
      // ~1.21.4 -> >=1.21.4 <1.22.0 ; ~1.21 -> >=1.21 <2.0
      const tp = parseVersion(target).parts;
      const vp = parseVersion(version).parts;
      const upper = tp.length >= 2 ? [tp[0]!, (tp[1] ?? 0) + 1] : [(tp[0] ?? 0) + 1];
      return compareVersions(version, target) >= 0 && compareParts(vp, upper) < 0;
    }
    case '^': {
      const tp = parseVersion(target).parts;
      const vp = parseVersion(version).parts;
      let upper: number[];
      if ((tp[0] ?? 0) > 0) upper = [(tp[0] ?? 0) + 1];
      else if ((tp[1] ?? 0) > 0) upper = [0, (tp[1] ?? 0) + 1];
      else upper = [0, 0, (tp[2] ?? 0) + 1];
      return compareVersions(version, target) >= 0 && compareParts(vp, upper) < 0;
    }
    default:
      return cmp === 0;
  }
}

function compareParts(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Compares two "a.b" API versions ("1.21" <= "1.21.4"). */
export function apiVersionCompatible(apiVersion: string, mcVersion: string): boolean {
  const api = parseVersion(apiVersion).parts;
  const mc = parseVersion(mcVersion).parts;
  // A plugin built for 1.21 runs on 1.21.x and newer; api "26.1" runs on 26.1+.
  const len = Math.min(2, Math.max(api.length, mc.length));
  for (let i = 0; i < len; i++) {
    const a = api[i] ?? 0;
    const m = mc[i] ?? 0;
    if (a < m) return true;
    if (a > m) return false;
  }
  return true;
}
