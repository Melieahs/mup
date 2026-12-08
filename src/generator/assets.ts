import { MupError } from '../core/errors.js';
import type { Arch, ArtifactFormat } from '../types.js';
import type { AssetCandidate, AssetChoice, AssetKind, ReleaseAsset } from './types.js';
import { escapeRegExp } from './naming.js';

const EXCLUDE_TOKENS = [
  'windows', 'win32', 'win64', 'linux', 'appimage', 'raspberry', 'msi', 'exe',
  'deb', 'rpm', 'android', 'ios', 'pdb', 'symbols', 'debug', 'source', 'checksums', 'sha256sums',
];

const UNIVERSAL_TOKENS = ['universal', 'universal2', 'fat', 'multiarch'];
const ARM_TOKENS = ['arm64', 'aarch64', 'apple-silicon', 'silicon', 'osx-arm64', 'mac-arm64', 'darwin-arm64'];
const X86_TOKENS = ['x86_64', 'x86-64', 'amd64', 'intel', 'x64', 'macos-x64', 'darwin-x64', 'osx-x64'];

function hasToken(name: string, token: string): boolean {
  return new RegExp('(^|[^a-z0-9])' + escapeRegExp(token) + '($|[^a-z0-9])', 'i').test(name);
}

export function formatOf(name: string): Exclude<ArtifactFormat, 'app'> | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || lower.endsWith('.tar')) return 'tar';
  if (lower.endsWith('.dmg')) return 'dmg';
  if (lower.endsWith('.iso')) return 'iso';
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.pkg')) return 'pkg';
  return null;
}

export function formatFromContentType(value: string | null | undefined): 'dmg' | 'zip' | 'tar' | 'iso' | null {
  if (value === null || value === undefined) return null;
  const type = value.split(';')[0].trim().toLowerCase();
  if (type.length === 0) return null;
  if (type === 'application/x-apple-diskimage' || type === 'application/x-apple-diskimage-compressed' || type.includes('diskimage')) {
    return 'dmg';
  }
  if (type === 'application/x-iso9660-image' || type === 'application/x-iso9660' || type === 'application/x-cd-image') {
    return 'iso';
  }
  if (type === 'application/zip' || type === 'application/x-zip-compressed' || type === 'application/x-zip') {
    return 'zip';
  }
  if (type === 'application/x-tar' || type === 'application/gzip' || type === 'application/x-gzip'
    || type === 'application/x-compressed-tar') {
    return 'tar';
  }
  return null;
}

export function isExcludedAsset(name: string): boolean {
  const lower = name.toLowerCase();
  if (/(^|[^a-z0-9])win-/i.test(lower)) return true;
  return EXCLUDE_TOKENS.some((token) => hasToken(lower, token));
}

export function archKindOf(name: string): AssetKind {
  const lower = name.toLowerCase();
  const universal = UNIVERSAL_TOKENS.some((token) => hasToken(lower, token));
  let arm = ARM_TOKENS.some((token) => hasToken(lower, token));
  const x86 = X86_TOKENS.some((token) => hasToken(lower, token));
  if (!arm) {
    const segments = lower.split(/[^a-z0-9]+/);
    if (segments.includes('apple') && !x86) arm = true;
  }
  if (universal || (arm && x86)) return 'universal';
  if (arm) return 'arm64';
  if (x86) return 'x86_64';
  return 'unknown';
}

export function archFromKind(kind: AssetKind, fallback: Arch): Arch {
  if (kind === 'universal') return 'universal';
  if (kind === 'arm64') return 'arm64';
  if (kind === 'x86_64') return 'x86_64';
  return fallback;
}

function scoreFor(kind: AssetKind): number {
  if (kind === 'universal') return 3;
  if (kind === 'arm64' || kind === 'x86_64') return 2;
  return 1;
}

function formatRank(format: Exclude<ArtifactFormat, 'app'>): number {
  if (format === 'dmg') return 5;
  if (format === 'iso') return 4;
  if (format === 'zip') return 3;
  if (format === 'tar') return 2;
  return 1;
}

export interface SelectOptions {
  arch: Arch;
  /** --asset regular expression (already validated). */
  pattern?: string;
  /** Explicit format, or one inferred from Content-Type for an extensionless asset. */
  format?: Exclude<ArtifactFormat, 'app'>;
  /** Human readable release label for messages. */
  label?: string;
}

export function selectAsset(assets: ReleaseAsset[], opts: SelectOptions): AssetChoice {
  const label = opts.label ?? 'release';
  const matcher = opts.pattern === undefined ? undefined : new RegExp(opts.pattern, 'i');
  const usable: AssetCandidate[] = [];
  for (const asset of assets) {
    const detected = formatOf(asset.name);
    let format: Exclude<ArtifactFormat, 'app'>;
    if (opts.format !== undefined) {
      if (detected !== null && detected !== opts.format) continue;
      format = detected ?? opts.format;
    } else {
      if (detected === null) continue;
      format = detected;
    }
    if (isExcludedAsset(asset.name)) continue;
    if (matcher !== undefined && !matcher.test(asset.name)) continue;
    const kind = archKindOf(asset.name);
    usable.push({ asset, format, kind, score: scoreFor(kind), formatRank: formatRank(format) });
  }
  if (usable.length === 0) {
    const suffix = opts.pattern === undefined ? '' : ' matching ' + opts.pattern;
    throw new MupError(3, 'no matching asset in ' + label + suffix, {
      hint: 'the release has no .dmg/.zip/.tar.gz asset for this platform',
    });
  }
  const hasNonPkg = usable.some((candidate) => candidate.format !== 'pkg');
  const eligible = usable.filter((candidate) => {
    if (candidate.format === 'pkg' && hasNonPkg) return false;
    if (opts.arch === 'universal') return candidate.kind === 'universal';
    return candidate.kind === opts.arch || candidate.kind === 'universal' || candidate.kind === 'unknown';
  });
  if (eligible.length === 0) {
    throw new MupError(3, 'no asset in ' + label + ' matches architecture ' + opts.arch, {
      hint: 'try --asset <regex> or --arch to pick another asset',
    });
  }
  eligible.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.formatRank !== a.formatRank) return b.formatRank - a.formatRank;
    if (a.asset.name.length !== b.asset.name.length) return a.asset.name.length - b.asset.name.length;
    return a.asset.name < b.asset.name ? -1 : a.asset.name > b.asset.name ? 1 : 0;
  });
  const chosen = eligible[0];
  return { ...chosen, arch: archFromKind(chosen.kind, opts.arch) };
}
