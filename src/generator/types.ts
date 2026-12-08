import type { Arch, ArtifactFormat, Manifest } from '../types.js';
import type { CmdResult } from '../platform/exec.js';

export type GenMode = 'github' | 'app' | 'url' | 'help' | 'version';

export interface GenOptions {
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  noColor: boolean;
  /** ISO 8601 timestamp forced for convertedAt / syncedAt. */
  now?: string;
  tag?: string;
  assetPattern?: string;
  /** Explicit artifact format for a direct asset link without a known extension. */
  format?: 'dmg' | 'zip' | 'tar' | 'iso';
  arch?: Arch;
  archExplicit: boolean;
  id?: string;
  out?: string;
  noInspect: boolean;
  url?: string;
  sha256?: string;
  archive?: string;
  submit?: string;
  /** Push straight to a source repository (owner/repo) instead of a local checkout. */
  push?: string;
  /** Directory inside the pushed repository; defaults to manifests. */
  pushDir?: string;
  /** Branch to push to; defaults to main. */
  pushBranch?: string;
  /** Do not write/update the repository index.json next to the manifests. */
  pushNoIndex: boolean;
  /** Preview --submit/--push/--out without writing any file. */
  dryRun: boolean;
  bundleId?: string;
  bundleName?: string;
  force: boolean;
  /** In megabytes; applies to the download needed for inspection. */
  maxDownloadMb: number;
}

export interface ParsedArgs {
  mode: GenMode;
  /** GitHub input, the local .app path for app mode, or the artifact URL for url mode. */
  input?: string;
  options: GenOptions;
  help: boolean;
  version: boolean;
}

/** Subset of process stdout/stderr used by main(), injectable for tests. */
export interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string | null;
  /** Content-Type reported by the GitHub API (used for extensionless assets). */
  content_type?: string | null;
}

export interface ReleaseInfo {
  tag_name: string;
  body?: string | null;
  target_commitish?: string | null;
  html_url?: string | null;
  assets: ReleaseAsset[];
}

export interface GithubInput {
  owner: string;
  repo: string;
  /** tag parsed from a release page or direct asset link; may be undefined. */
  tag?: string;
  /** asset name parsed from a direct asset link. */
  asset?: string;
}

export type AssetKind = 'universal' | 'arm64' | 'x86_64' | 'unknown';

export interface AssetCandidate {
  asset: ReleaseAsset;
  format: Exclude<ArtifactFormat, 'app'>;
  kind: AssetKind;
  score: number;
  formatRank: number;
}

export interface AssetChoice extends AssetCandidate {
  /** Architecture to write when no lipo inspection happens. */
  arch: Arch;
}

export interface InspectedBundle {
  appPath: string;
  bundleId?: string;
  displayName?: string;
  bundleName?: string;
  shortVersion?: string;
  bundleVersion?: string;
  minOs?: string;
  executable?: string;
  uiElement: boolean;
  archs: Arch[];
  sparkle: boolean;
}

export type RunFn = (command: string, args: string[], opts?: { timeoutMs?: number }) => CmdResult;

/** Everything the generator needs from its environment; tests replace pieces. */
export interface GenDeps {
  fetchImpl: typeof fetch;
  run: RunFn;
  version: string;
  home: string;
  hostArch: Arch;
  now: string;
}

export interface GenResult {
  manifest: Manifest;
  /** Written manifest path; null when the manifest went to stdout. */
  path: string | null;
  warnings: string[];
  /** manual/index.json updated by --submit. */
  submitIndex?: string;
  /** --submit found an identical manifest already in place. */
  alreadyPresent?: boolean;
  /** --submit decision: would-write / already-present / would-overwrite / conflict. */
  submitState?: 'would-write' | 'already-present' | 'would-overwrite' | 'conflict';
  /** An existing --submit manifest was (or would be) overwritten. */
  overwritten?: boolean;
  /** An existing --submit manifest differs and --force was not given. */
  conflict?: boolean;
  /** JSON Pointers for the first 10 differences. */
  differences?: string[];
  /** Total number of differences, including those not listed. */
  differenceCount?: number;
  /** Set when the existing manual manifest is not valid JSON. */
  comparisonError?: string;
  /** The result is a plan only; nothing was written. */
  dryRun?: boolean;
}
