/**
 * Repository sync (mup update): validate every manifest of a native source,
 * copy validated manifests into $MUP_ROOT/repos/<name>/manifests, keep a
 * filtered copy of the source index for that repo, and record repo.json.
 *
 * Bad manifests are skipped and never copied (B03/B04); a bad source keeps the
 * previous copy and records state=error (B01) so update can report one line.
 * A source may be a local directory / file:// URL or an https:// URL (P0
 * client sync); both branches share the same on-disk layout and validation.
 */

import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Arch, RepoConfig, RepoIndex, RepoIndexEntry, RepoMeta } from '../types.js';
import { atomicWriteFile, atomicWriteJson, ensureDir } from '../core/atomic.js';
import { loadManifest } from '../core/manifest.js';
import { rootPaths } from '../core/paths.js';
import { fetchRepoIndex, isHttpsSource } from './http-source.js';
import { readSourceIndex, repoSourcePath } from './source-index.js';
import { syncTapRepo } from './tap.js';

export interface SyncOptions {
  home?: string;
  hostArch?: Arch;
  osVersion?: string;
  /** https request timeout in ms (tests); defaults to http-source's limit */
  httpTimeoutMs?: number;
  /** https manifest concurrency (tests); defaults to 4 */
  httpConcurrency?: number;
}

export interface SyncResult {
  meta: RepoMeta;
  /** successfully validated manifests */
  packages: number;
  /** one line per rejected manifest (already "invalid manifest ...") */
  skipped: string[];
  /** non-fatal notes (source-level failure, ignored entries) */
  warnings: string[];
  /** true when a remote source answered 304 and the previous copy was kept */
  notModified?: boolean;
}

function repoJsonPath(root: string, name: string): string {
  return path.join(rootPaths(root).reposDir, name, 'repo.json');
}

function readPreviousMeta(root: string, name: string): RepoMeta | null {
  const filePath = repoJsonPath(root, name);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as RepoMeta;
  } catch {
    return null;
  }
}

function copyManifest(filePath: string, destination: string): void {
  atomicWriteFile(destination, readFileSync(filePath, 'utf8'), 0o644);
}

function pruneManifests(manifestsDir: string, keepIds: Set<string>): void {
  if (!existsSync(manifestsDir)) return;
  let entries: string[];
  try {
    entries = readdirSync(manifestsDir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    if (keepIds.has(entry.slice(0, -5))) continue;
    try {
      rmSync(path.join(manifestsDir, entry), { force: true });
    } catch {
      /* stale copies are harmless; the next successful sync removes them */
    }
  }
}

/** Sync one configured repo; never throws for source/manifest problems. */
export async function syncRepo(root: string, repo: RepoConfig, opts: SyncOptions = {}): Promise<SyncResult> {
  // A tap is a GitHub repository converted client-side into the same native
  // layout, so it must be handled before the generic https branch.
  if (repo.kind === 'tap') {
    return syncTapRepo(root, repo, {
      home: opts.home,
      hostArch: opts.hostArch,
      osVersion: opts.osVersion,
      timeoutMs: opts.httpTimeoutMs,
    });
  }
  if (isHttpsSource(repo.path)) return syncHttpsRepo(root, repo, opts);
  return syncLocalRepo(root, repo, opts);
}

function syncLocalRepo(root: string, repo: RepoConfig, opts: SyncOptions): SyncResult {
  const paths = rootPaths(root);
  const name = repo.name;
  const priority = typeof repo.priority === 'number' ? repo.priority : 100;
  const previous = readPreviousMeta(root, name);
  const now = new Date().toISOString();
  const repoDir = path.join(paths.reposDir, name);
  const manifestsDir = path.join(repoDir, 'manifests');

  let sourcePath = '';
  let index: RepoIndex;
  try {
    sourcePath = repoSourcePath(repo.path);
    index = readSourceIndex(repo.path);
  } catch (err) {
    const message = (err as Error).message;
    ensureDir(repoDir);
    const meta: RepoMeta = {
      schemaVersion: 1,
      name,
      path: repo.path,
      kind: repo.kind,
      priority,
      addedAt: previous?.addedAt,
      lastSyncedAt: previous?.lastSyncedAt ?? now,
      state: 'error',
      error: message,
    };
    atomicWriteJson(repoJsonPath(root, name), meta);
    return { meta, packages: 0, skipped: [], warnings: [message] };
  }

  ensureDir(manifestsDir);
  const skipped: string[] = [];
  const successful: RepoIndexEntry[] = [];
  const keepIds = new Set<string>();

  for (const entry of index.packages) {
    const sourceManifest = path.resolve(sourcePath, entry.manifest);
    try {
      loadManifest(sourceManifest, {
        expectedId: entry.id,
        sourceRoot: sourcePath,
        home: opts.home,
        hostArch: opts.hostArch,
        osVersion: opts.osVersion,
        // A30: an http artifact must not vanish from the index; install()
        // re-validates without this flag and refuses it with exit code 7.
        allowInsecureArtifacts: true,
      });
      copyManifest(sourceManifest, path.join(manifestsDir, entry.id + '.json'));
      successful.push(entry);
      keepIds.add(entry.id);
    } catch (err) {
      skipped.push((err as Error).message);
    }
  }

  pruneManifests(manifestsDir, keepIds);
  atomicWriteJson(path.join(repoDir, 'index.json'), { schemaVersion: 1, packages: successful });

  const meta: RepoMeta = {
    schemaVersion: 1,
    name,
    path: repo.path,
    kind: repo.kind,
    priority,
    addedAt: previous?.addedAt ?? now,
    lastSyncedAt: now,
    state: 'ok',
    packages: successful.length,
  };
  atomicWriteJson(repoJsonPath(root, name), meta);
  return { meta, packages: successful.length, skipped, warnings: [] };
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function countLocalPackages(root: string, name: string): number {
  const filePath = path.join(rootPaths(root).reposDir, name, 'index.json');
  if (!existsSync(filePath)) return 0;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { packages?: unknown };
    return Array.isArray(parsed.packages) ? parsed.packages.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Sync an https source. The wire is handled by http-source: this function only
 * validates the fetched manifests (same V1-V9 rules as a local source), keeps
 * the previous copy when the index cannot be fetched or parsed, and records
 * repo.json with the validators used by the next conditional request.
 */
async function syncHttpsRepo(root: string, repo: RepoConfig, opts: SyncOptions): Promise<SyncResult> {
  const paths = rootPaths(root);
  const name = repo.name;
  const priority = typeof repo.priority === 'number' ? repo.priority : 100;
  const previous = readPreviousMeta(root, name);
  const now = new Date().toISOString();
  const repoDir = path.join(paths.reposDir, name);
  const manifestsDir = path.join(repoDir, 'manifests');
  const metaFile = repoJsonPath(root, name);
  const etag = asString(previous?.etag);
  const lastModified = asString(previous?.lastModified);

  let fetched: Awaited<ReturnType<typeof fetchRepoIndex>>;
  try {
    fetched = await fetchRepoIndex(repo.path, {
      timeoutMs: opts.httpTimeoutMs,
      etag,
      lastModified,
    });
  } catch (err) {
    const message = (err as Error).message;
    ensureDir(repoDir);
    const meta: RepoMeta = {
      schemaVersion: 1,
      name,
      path: repo.path,
      kind: repo.kind,
      priority,
      addedAt: previous?.addedAt,
      lastSyncedAt: previous?.lastSyncedAt ?? now,
      state: 'error',
      error: message,
      etag: previous?.etag,
      lastModified: previous?.lastModified,
    };
    atomicWriteJson(metaFile, meta);
    return { meta, packages: 0, skipped: [], warnings: [message] };
  }

  if (fetched.notModified) {
    const packages = countLocalPackages(root, name);
    ensureDir(repoDir);
    // A 304 only proves the index is unchanged; manifest content upstream may
    // still have been corrected (a fixed bundleName, a new SHA-256) under the
    // same version. Drop the cached copies so the next lazy fetch sees current
    // content instead of serving a stale manifest forever.
    pruneManifests(manifestsDir, new Set());
    rmSync(path.join(repoDir, 'archive-index.json'), { force: true });
    const meta: RepoMeta = {
      schemaVersion: 1,
      name,
      path: repo.path,
      kind: repo.kind,
      priority,
      addedAt: previous?.addedAt ?? now,
      lastSyncedAt: now,
      state: 'ok',
      packages,
      etag: fetched.etag ?? previous?.etag,
      lastModified: fetched.lastModified ?? previous?.lastModified,
    };
    atomicWriteJson(metaFile, meta);
    return { meta, packages, skipped: [], warnings: [], notModified: true };
  }

  const index = fetched.index as RepoIndex;
  ensureDir(manifestsDir);
  // P0 large official source: sync only the index. Manifest downloads and the
  // V1-V12 check happen on first use (ensureRemoteManifest), so update stays
  // fast for sources with thousands of manifests. Cached manifests from a
  // previous version are dropped to avoid serving stale content.
  pruneManifests(manifestsDir, new Set());
  // The archive index is fetched lazily on the first @version install; drop the
  // cached copy so a synced source never resolves against a stale version list.
  rmSync(path.join(repoDir, 'archive-index.json'), { force: true });
  const successful: RepoIndexEntry[] = [...index.packages];
  const skipped: string[] = [];
  atomicWriteJson(path.join(repoDir, 'index.json'), { schemaVersion: 1, packages: successful });

  const meta: RepoMeta = {
    schemaVersion: 1,
    name,
    path: repo.path,
    kind: repo.kind,
    priority,
    addedAt: previous?.addedAt ?? now,
    lastSyncedAt: now,
    state: 'ok',
    packages: successful.length,
    etag: fetched.etag ?? previous?.etag,
    lastModified: fetched.lastModified ?? previous?.lastModified,
  };
  atomicWriteJson(metaFile, meta);
  return { meta, packages: successful.length, skipped, warnings: [] };
}
