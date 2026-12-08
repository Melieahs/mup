/**
 * Shared types for the mup-cask-convert converter.
 *
 * The converter is a build-time tool (docs/cask-conversion.md): it turns
 * Homebrew Cask JSON into mup manifests. It never talks to the network in
 * this implementation (offline input only); format probing is suffix based.
 */

import type { Manifest } from '../types.js';

/** Target architecture for variant selection. */
export type TargetArch = 'x86_64' | 'arm64';

/** Download container format inferred from the artifact URL (docs 4.7). */
export type DownloadFormat = 'dmg' | 'zip' | 'tar' | 'pkg' | 'iso';

export type ConversionStatus = 'ok' | 'skipped' | 'failed';

export interface ConvertOptions {
  arch: TargetArch;
  /** macOS major version, e.g. 11, 14, 26. */
  macos: number;
  /** Injected timestamp for deterministic output (--now). */
  now: string;
  /** Injected $HOME used by the V8 self-check (tests make it explicit). */
  home?: string;
  /** url -> download format overrides (offline replacement for HEAD probing). */
  formatHints?: Record<string, string>;
}

/** One converted cask; status !== 'ok' means no manifest was written. */
export interface ConvertedPackage {
  token: string;
  id: string;
  status: ConversionStatus;
  reason?: string;
  version?: string;
  /** download container format; null/undefined means "unknown, sniff later" */
  format?: DownloadFormat | null;
  /** selected variation key, or "base" when no variation was applied */
  variant?: string;
  unsupported: string[];
  manifest?: Manifest;
  language?: string;
}

export interface ConversionResult {
  options: ConvertOptions;
  packages: ConvertedPackage[];
  generatedAt: string;
}

/** A parsed cask object; every field is validated softly at conversion time. */
export type CaskObject = Record<string, unknown>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function asStringArray(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

export function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Result of JSON pointer-ish lookups without throwing. */
export function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
