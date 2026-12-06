/**
 * Cask variation selection (docs/cask-conversion.md section 5).
 *
 * Variations are partial overrides of the base cask. The key encodes the
 * target: "<code>" (x86_64 macOS major) or "arm64_<code>". Selection is
 * deterministic: exact (arch, macOS) match -> highest same-arch code not newer
 * than the target -> base.
 */

import type { TargetArch } from './types.js';
import { isRecord } from './types.js';

/** macOS marketing code names used by Homebrew Cask (docs 5.1). */
export const MACOS_CODE_NAMES: Record<string, number> = {
  big_sur: 11,
  monterey: 12,
  ventura: 13,
  sonoma: 14,
  sequoia: 15,
  tahoe: 26,
  golden_gate: 27,
};

export const MIN_SUPPORTED_MACOS = 11;

export function majorForCodeName(name: string): number | undefined {
  return MACOS_CODE_NAMES[name];
}

export function isMacosCodeName(value: string): boolean {
  return Object.prototype.hasOwnProperty.call(MACOS_CODE_NAMES, value);
}

export function codeNameForMajor(major: number): string | undefined {
  for (const [code, value] of Object.entries(MACOS_CODE_NAMES)) {
    if (value === major) return code;
  }
  return undefined;
}

export interface MacosTargetOk {
  ok: true;
  major: number;
  canonical: string;
  warning?: string;
}
export interface MacosTargetError {
  ok: false;
  message: string;
}
export type MacosTarget = MacosTargetOk | MacosTargetError;

/**
 * Parse --macos: a major number (11, 14, 26) or a code name (sonoma, tahoe).
 * Patch versions (15.3) are a usage error per docs 5.7.2.
 */
export function parseMacosTarget(raw: string): MacosTarget {
  const value = raw.trim().toLowerCase();
  if (value === '') return { ok: false, message: '--macos must not be empty' };
  if (/^\d+\./.test(value)) {
    return { ok: false, message: '--macos accepts a major version or code name, not a patch version: ' + raw };
  }
  if (/^\d+$/.test(value)) {
    const major = Number(value);
    if (!Number.isSafeInteger(major) || major <= 0) {
      return { ok: false, message: '--macos must be a positive major version: ' + raw };
    }
    if (major < MIN_SUPPORTED_MACOS) {
      return {
        ok: true,
        major: MIN_SUPPORTED_MACOS,
        canonical: String(MIN_SUPPORTED_MACOS),
        warning: 'macOS ' + major + ' is below the supported minimum; treated as ' + MIN_SUPPORTED_MACOS,
      };
    }
    return { ok: true, major, canonical: String(major) };
  }
  const byCode = majorForCodeName(value);
  if (byCode !== undefined) {
    return { ok: true, major: byCode, canonical: String(byCode) };
  }
  return { ok: false, message: 'unknown macOS code name: ' + raw };
}

export interface VariantSelection {
  /** selected variation key, or null for the base cask */
  key: string | null;
  reason: 'exact' | 'highest-le' | 'base';
  /** keys that look like variations but are not in the known table */
  unknownKeys: string[];
}

export interface VariationArchInfo {
  arch: TargetArch;
  major: number;
}

export function variantKeyArch(key: string): TargetArch {
  return key.startsWith('arm64_') ? 'arm64' : 'x86_64';
}

export function variantKeyMajor(key: string): number {
  const base = key.startsWith('arm64_') ? key.slice('arm64_'.length) : key;
  const major = majorForCodeName(base);
  return major ?? 0;
}

/**
 * Select at most one variation key (docs 5.3). Only known non-Linux keys are
 * considered; unknown keys are reported but never applied.
 */
export function selectVariant(
  variations: unknown,
  arch: TargetArch,
  macos: number,
): VariantSelection {
  const map = isRecord(variations) ? variations : {};
  const unknownKeys: string[] = [];
  const knownKeys: string[] = [];
  for (const key of Object.keys(map)) {
    if (key === '') continue;
    if (key.endsWith('_linux')) continue;
    const base = key.startsWith('arm64_') ? key.slice('arm64_'.length) : key;
    if (!isMacosCodeName(base)) {
      unknownKeys.push(key);
      continue;
    }
    if (map[key] === null || map[key] === undefined) continue;
    knownKeys.push(key);
  }
  unknownKeys.sort();

  const codeName = codeNameForMajor(macos);
  if (codeName) {
    const exact = arch === 'arm64' ? 'arm64_' + codeName : codeName;
    if (knownKeys.includes(exact)) {
      return { key: exact, reason: 'exact', unknownKeys };
    }
  }

  const candidates = knownKeys
    .map((key) => ({ key, arch: variantKeyArch(key), major: variantKeyMajor(key) }))
    .filter((entry) => entry.arch === arch && entry.major !== 0 && entry.major <= macos)
    .sort((left, right) => {
      if (right.major !== left.major) return right.major - left.major;
      return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
    });
  if (candidates.length > 0) {
    return { key: candidates[0].key, reason: 'highest-le', unknownKeys };
  }
  return { key: null, reason: 'base', unknownKeys };
}

/** Shallow merge of one variation over the base cask (arrays replace). */
export function mergeVariant(base: Record<string, unknown>, override: unknown): Record<string, unknown> {
  if (!isRecord(override)) return base;
  return { ...base, ...override };
}

export type UrlArch = 'arm64' | 'x86_64' | 'universal' | 'unknown';

/** Infer the architecture a URL points at (docs 5.6). */
export function archOfUrl(url: string): UrlArch {
  const lower = url.toLowerCase();
  if (/arm64|aarch64/.test(lower)) return 'arm64';
  if (/intel64|x86_64|i386|x64/.test(lower)) return 'x86_64';
  if (/universal/.test(lower)) return 'universal';
  return 'unknown';
}

export interface LanguageSelection {
  merged: Record<string, unknown>;
  language?: string;
}

/**
 * Apply the default language variation (docs 5.4). The default entry usually
 * only names the language; when it carries url/sha256 they override.
 */
export function applyLanguageVariation(merged: Record<string, unknown>): LanguageSelection {
  const entries = Array.isArray(merged.language_variations) ? merged.language_variations : [];
  const records = entries.filter(isRecord);
  if (records.length === 0) return { merged };
  const selected = records.find((entry) => entry.default === true) ?? records[0];
  const language =
    (typeof selected.value === 'string' ? selected.value : undefined) ??
    (Array.isArray(selected.languages)
      ? selected.languages.find((entry): entry is string => typeof entry === 'string')
      : undefined);
  const override: Record<string, unknown> = {};
  if (typeof selected.url === 'string' && selected.url !== '') override.url = selected.url;
  if (typeof selected.sha256 === 'string' && selected.sha256 !== '') override.sha256 = selected.sha256;
  const next = Object.keys(override).length > 0 ? { ...merged, ...override } : merged;
  return { merged: next, language };
}
