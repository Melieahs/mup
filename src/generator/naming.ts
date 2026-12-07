import { EXIT } from '../core/errors.js';
import { VERSION_PATTERN } from '../core/version.js';

function fail(message: string, hint?: string): never {
  const err = new Error(message) as Error & { code?: number; hint?: string };
  err.code = EXIT.RUNTIME;
  err.hint = hint;
  throw err;
}

export function titleCaseRepo(repo: string): string {
  return repo
    .replace(/[-_]/g, ' ')
    .split(' ')
    .filter((word) => word.length > 0)
    .map((word) => (/[A-Z0-9]/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

/** Strip exactly one leading v/V from a release tag. */
export function stripTag(tag: string): string {
  return tag.replace(/^[vV]/, '');
}

export function versionFromTag(tag: string): string {
  const version = stripTag(tag);
  if (!VERSION_PATTERN.test(version) || !/[0-9]/.test(version)) {
    fail('cannot derive a version from tag "' + tag + '"', 'use github mode against a release with versioned assets');
  }
  return version;
}

export function requireVersion(value: string | undefined, source: string): string {
  if (value === undefined || value.trim().length === 0) {
    fail('cannot determine the package version (' + source + ' is empty)');
  }
  const trimmed = value.trim();
  if (!VERSION_PATTERN.test(trimmed)) {
    fail('invalid version "' + trimmed + '" from ' + source, 'versions match ' + VERSION_PATTERN.source);
  }
  return trimmed;
}

/** macOS LSMinimumSystemVersion normalization: 13.0 -> 13, 10.15.7 -> 10.15. */
export function normalizeMinOs(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!/^[0-9]+(?:\.[0-9]+)*$/.test(trimmed)) return undefined;
  const parts = trimmed.split('.');
  if (parts.length > 3) return undefined;
  const major = Number(parts[0]);
  if (!Number.isFinite(major)) return undefined;
  if (major >= 11) return String(major);
  if (major === 10) return parts.length >= 2 ? parts[0] + '.' + parts[1] : '10';
  return trimmed;
}

export function cleanDescription(body: string | null | undefined): string | undefined {
  if (body === null || body === undefined) return undefined;
  const cleaned = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length === 0) return undefined;
  return cleaned.length > 500 ? cleaned.slice(0, 500) : cleaned;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
}

/** Infer "<Name>.app" from common asset names; undefined when not reliable. */
export function inferBundleName(assetName: string): string | undefined {
  const suffixMatch = assetName.match(/^(.+?)\.app\.(?:zip|tar\.gz|tgz)$/i);
  if (suffixMatch) return suffixMatch[1] + '.app';
  return undefined;
}

export function vendorFromBundleId(bundleId: string | undefined): string | undefined {
  if (bundleId === undefined) return undefined;
  const first = bundleId.split('.')[0];
  return first.length > 0 ? first : undefined;
}
