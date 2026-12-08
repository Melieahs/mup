/**
 * mup cross-layer type contract.
 *
 * Mirrors docs/p0-architecture.md section 3 (which mirrors
 * schema/manifest.schema.json for Manifest / Artifact) and
 * docs/p0-requirements.md section 3 for on-disk documents.
 *
 * This file is the public type barrel for every layer (cli -> core -> platform).
 * core/types.ts re-exports it so both import paths stay valid.
 */

import type { MupError as MupErrorType } from './core/errors.js';

/** Architecture enum: schema os.arch / artifact.arch. */
export type Arch = 'x86_64' | 'arm64' | 'universal';
export type Scope = 'user' | 'system';
export type ArtifactType = 'app' | 'pkg';
export type ArtifactFormat = 'app' | 'dmg' | 'zip' | 'tar' | 'pkg' | 'iso';
export type UpdateStrategy = 'managed' | 'self' | 'disabled' | 'manual';

/** Install target of one artifact (schema $defs/artifact.properties.install). */
export interface ArtifactInstall {
  scope: Scope;
  /** e.g. ~/Applications or /Applications */
  dir: string;
  /** final bundle name/path; defaults to bundleName */
  target?: string;
}

/** One artifact entry (schema $defs/artifact, additionalProperties: false). */
export interface Artifact {
  type: ArtifactType;
  format: ArtifactFormat;
  /** P0 consumes file:// (offline fixtures) and https (A9); http is rejected by V5. */
  url: string;
  /** 64 lowercase hex chars; absent = not provided upstream (no automatic upgrade). */
  sha256?: string;
  size?: number;
  arch?: Arch[];
  bundleId?: string;
  /** e.g. "Firefox.app"; required by schema when type is "app". */
  bundleName?: string;
  /**
   * Extra HTTP request headers for https downloads (t40). Keys are restricted
   * to user-agent/referer by the schema; file:// acquisition ignores them.
   */
  headers?: {
    'user-agent'?: string;
    referer?: string;
  };
  install: ArtifactInstall;
}

export interface ManifestUpstream {
  source: string;
  ref?: string;
  url?: string;
  syncedAt?: string;
  commit?: string;
}

export interface ManifestOs {
  min?: string;
  max?: string;
  arch?: Arch[];
}

export interface ManifestUpdate {
  strategy?: UpdateStrategy;
  detect?: string;
}

export interface ManifestUninstall {
  bundleIds?: string[];
  /** P0 does not consume these (remove only deletes the bundle); still V9-validated. */
  paths?: string[];
  pkgReceipts?: string[];
}

export interface ManifestPurge {
  paths?: string[];
  trash?: boolean;
}

export interface UnsupportedFeature {
  feature: string;
  reason: string;
}

export interface ManifestProvenance {
  converter?: { name?: string; version?: string; protocol?: number };
  convertedAt?: string;
  sourceRepo?: string;
}

/** Top-level manifest (schema/manifest.schema.json, additionalProperties: false). */
export interface Manifest {
  schemaVersion: 1;
  /** ^[a-z0-9][a-z0-9._-]*$ */
  id: string;
  name: string;
  /** Non-empty, may be non-semver (2024.10.1, 3.0.20.1, 141.0.3, ...). */
  version: string;
  description?: string;
  homepage?: string;
  license?: string;
  vendor?: string;
  upstream?: ManifestUpstream;
  os?: ManifestOs;
  /** minItems 1 */
  artifacts: Artifact[];
  update?: ManifestUpdate;
  uninstall?: ManifestUninstall;
  purge?: ManifestPurge;
  unsupported?: UnsupportedFeature[];
  notes?: string;
  provenance?: ManifestProvenance;
}

/** Signature / notarization result: informational only, never blocks (A10). */
export interface SignatureInfo {
  codesign: 'pass' | 'fail' | 'skipped';
  spctl: 'pass' | 'fail' | 'skipped';
  teamId?: string;
  checkedAt: string;
}

/** state/installed.json record (requirements section 3.5 + A10 signature). */
export interface InstalledRecord {
  version: string;
  source: string;
  /** ISO 8601 UTC */
  installedAt: string;
  /** absolute path under install.dir, ending in .app */
  path: string;
  bundleId?: string;
  sha256?: string;
  artifactIndex: number;
  signature?: SignatureInfo;
  /** Pin the package at this version (explicit @version install/upgrade). */
  hold?: boolean;
  /** The version the user explicitly pinned to, when hold came from @version. */
  requestedVersion?: string;
  /** Forward compatibility: unknown fields are read and written back untouched. */
  [key: string]: unknown;
}

/** state/installed.json root; a missing file equals { schemaVersion: 1, packages: {} }. */
export interface InstalledState {
  schemaVersion: 1;
  packages: Record<string, InstalledRecord>;
  [key: string]: unknown;
}

/** repos/<name>/repo.json (requirements 5.3.4 / repo-design 3.3 subset). */
export interface RepoMeta {
  schemaVersion: 1;
  name: string;
  path: string;
  kind: 'native' | 'cask' | 'tap';
  priority: number;
  addedAt?: string;
  lastSyncedAt?: string;
  state: 'ok' | 'error' | 'disabled';
  error?: string;
  [key: string]: unknown;
}

/** One entry of a native source index.json (requirements 3.3). */
export interface RepoIndexEntry {
  id: string;
  name: string;
  version: string;
  /** manifest path relative to the source root, e.g. "manifests/hello-zip.json" */
  manifest: string;
}

/** Native source index.json root. */
export interface RepoIndex {
  schemaVersion: 1;
  packages: RepoIndexEntry[];
  [key: string]: unknown;
}

/** One entry of the merged index index/index.json (requirements 3.4). */
export interface GlobalIndexEntry {
  id: string;
  name: string;
  version: string;
  source: string;
  priority: number;
  /** path relative to $MUP_ROOT, e.g. "repos/fixture-local/manifests/hello-zip.json" */
  manifestPath: string;
  [key: string]: unknown;
}

/** Merged index root. */
export interface GlobalIndex {
  schemaVersion: 1;
  generatedAt: string;
  packages: Record<string, GlobalIndexEntry>;
  [key: string]: unknown;
}

/** config.json repos[] entry. */
export interface RepoConfig {
  name: string;
  kind: 'native' | 'cask' | 'tap';
  /** absolute directory path or file:// URL (A8: P0 accepts local sources only) */
  path: string;
  /** default 100 */
  priority?: number;
  /** default true */
  enabled?: boolean;
  [key: string]: unknown;
}

/** config.json root (A8: written by repo add/remove, read elsewhere). */
export interface Config {
  schemaVersion: 1;
  install: { dir: string; [key: string]: unknown };
  repos: RepoConfig[];
  /**
   * Security escape hatches. allowInsecureHttp lets a source serve artifacts
   * over plain http (for example a LAN CDN): the manifest still comes from a
   * trusted https source and the sha256 in it still protects integrity.
   */
  security?: { allowInsecureHttp?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

/** Lock file content: $MUP_ROOT/locks/state.lock. */
export interface LockInfo {
  pid: number;
  command: string;
  startedAt: string;
}

/** Install plan produced by core/installer buildInstallPlan (t5 uses it for output). */
export interface InstallPlan {
  id: string;
  version: string;
  source: string;
  repoName: string;
  manifest: Manifest;
  artifact: Artifact;
  artifactIndex: number;
  /** resolved absolute path for file:// artifacts; null for https */
  artifactFile: string | null;
  artifactScheme: 'file' | 'https';
  targetDir: string;
  targetPath: string;
  targetExists: 'absent' | 'unmanaged' | 'managed-same' | 'managed-diff';
  alreadyInstalled: boolean;
}

/** Data a successful command hands to the output layer; failures throw MupError. */
export interface CommandData {
  json: unknown;
  lines: string[];
  stderrLines?: string[];
}

/** What main.ts finally renders. */
export interface CommandResult {
  exitCode: number;
  json: {
    ok: boolean;
    command: string;
    data?: unknown;
    error?: { code: number; message: string; hint?: string };
  } | null;
}

// Public barrel: keep MupError / EXIT importable from src/types.ts (task
// acceptance) while the implementation lives in core/errors.ts.
export { MupError, EXIT, isMupError } from './core/errors.js';
export type { ExitCode, MupErrorOptions } from './core/errors.js';
export type MupErrorClass = MupErrorType;
