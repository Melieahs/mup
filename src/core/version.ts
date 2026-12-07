/**
 * Version comparison for manifest.version values.
 *
 * mup does not require semver: real macOS manifests carry versions such as
 * 141.0.3 (Firefox), 2024.10.1 (date-based) and 3.0.20.1 (four-part upstream
 * build numbers). Comparison is segment-wise: numeric segments compare
 * numerically, non-numeric segments compare as strings, missing segments count
 * as zero, a single leading "v" is ignored.
 */

import { EXIT, MupError } from './errors.js';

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

/**
 * Strict version shape for every version used as a path segment (backups,
 * cache files) or printed next to a trusted comparison.
 *
 * Real manifests use 1.0.0, 141.0.3, 2024.10.1 and 3.0.20.1, all of which
 * match. The expression cannot match "/", "\\", ".." or a leading ".", so a
 * forged CFBundleShortVersionString ("../../evil") cannot escape the backup
 * directory it is joined under.
 */
export const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

export function isValidVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION_PATTERN.test(value);
}

/** Throw RUNTIME for a version that is unsafe as a path segment. */
export function assertSafeVersion(value: unknown, context: string): asserts value is string {
  if (isValidVersion(value)) return;
  throw new MupError(EXIT.RUNTIME, 'invalid version in ' + context + ': ' + JSON.stringify(value), {
    reason: 'versions must match ' + VERSION_PATTERN.source + '; path separators and ".." are rejected',
  });
}

/** Stable sort helper for packages by version, newest first. */
export function sortByVersionDesc<T>(items: T[], versionOf: (item: T) => string): T[] {
  return [...items].sort((a, b) => compareVersions(versionOf(b), versionOf(a)));
}
