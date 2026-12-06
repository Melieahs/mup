/**
 * Version comparison for manifest.version values.
 *
 * mup does not require semver: real macOS manifests carry versions such as
 * 141.0.3 (Firefox), 2024.10.1 (date-based) and 3.0.20.1 (four-part upstream
 * build numbers). Comparison is segment-wise: numeric segments compare
 * numerically, non-numeric segments compare as strings, missing segments count
 * as zero, a single leading "v" is ignored.
 */

function normalize(version: string): string[] {
  const trimmed = version.trim().replace(/^[vV]/, '');
  if (trimmed === '') return ['0'];
  return trimmed.split('.');
}

function isNumeric(segment: string): boolean {
  return /^[0-9]+$/.test(segment);
}

/** -1 when a < b, 0 when equal, 1 when a > b. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const left = normalize(a);
  const right = normalize(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const l = left[i] ?? '0';
    const r = right[i] ?? '0';
    if (l === r) continue;
    if (isNumeric(l) && isNumeric(r)) {
      const ln = Number(l);
      const rn = Number(r);
      if (ln !== rn) return ln < rn ? -1 : 1;
      continue;
    }
    return l < r ? -1 : 1;
  }
  return 0;
}

/** True when candidate is strictly newer than current. */
export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

/** Stable sort helper for packages by version, newest first. */
export function sortByVersionDesc<T>(items: T[], versionOf: (item: T) => string): T[] {
  return [...items].sort((a, b) => compareVersions(versionOf(b), versionOf(a)));
}
