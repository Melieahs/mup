/**
 * GitHub Cask taps (repo add deskflow/tap).
 *
 * A tap is fetched as a tarball from codeload.github.com (no git binary and no
 * GitHub API rate limit involved), every Casks/**\/*.rb file is read with the
 * static DSL reader, converted with the same mapCask converter as the official
 * source, and written into $MUP_ROOT/repos/<name>/ in the normal native-source
 * layout so install/show/list need no tap-specific code path.
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteFile, atomicWriteJson, ensureDir } from '../core/atomic.js';
import { EXIT, MupError } from '../core/errors.js';
import { rootPaths } from '../core/paths.js';
import { mapCask } from '../converter/map.js';
import { parseCaskRuby } from '../converter/ruby.js';
import type { TargetArch } from '../converter/types.js';
import { acquireArtifact } from '../platform/download.js';
import { runCmd } from '../platform/exec.js';
import type { Arch, Manifest, RepoConfig, RepoIndex, RepoIndexEntry, RepoMeta } from '../types.js';
import type { SyncResult } from './sync.js';

export interface GithubRepoRef {
  owner: string;
  repo: string;
}

export interface TapSyncOptions {
  home?: string;
  hostArch?: Arch | TargetArch;
  osVersion?: string;
  timeoutMs?: number;
  /** test seam: fetch a tarball URL to a destination file */
  fetchTarball?: (url: string, dest: string) => Promise<void>;
}

const GITHUB_REPO = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;
const SHORTHAND = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

/** Parse https://github.com/owner/repo (a tap) — not a raw file URL. */
export function githubRepoRef(raw: string): GithubRepoRef | undefined {
  const match = GITHUB_REPO.exec(raw.trim());
  if (match === null) return undefined;
  if (match[2] === 'raw' || match[2] === 'releases') return undefined;
  return { owner: match[1], repo: match[2] };
}

/** Parse the Tap shorthand owner/tap (no scheme, no leading slash). */
export function tapShorthand(raw: string): GithubRepoRef | undefined {
  const value = raw.trim();
  if (value.includes('://') || value.startsWith('/') || value.startsWith('.')) return undefined;
  const match = SHORTHAND.exec(value);
  if (match === null) return undefined;
  return { owner: match[1], repo: match[2] };
}

/** owner/tap -> owner/homebrew-tap, the conventional Homebrew tap name. */
export function tapUrl(ref: GithubRepoRef): string {
  const repo = ref.repo.startsWith('homebrew-') ? ref.repo : 'homebrew-' + ref.repo;
  return 'https://github.com/' + ref.owner + '/' + repo;
}

/** Stable repo name: owner + tap name, e.g. deskflow/homebrew-tap -> deskflow-tap. */
export function deriveTapName(ref: GithubRepoRef, url: string): string {
  const repo = url.replace(/^https:\/\/github\.com\/[^/]+\//i, '');
  const base = repo.startsWith('homebrew-') ? repo.slice('homebrew-'.length) : repo;
  const name = (ref.owner + '-' + base)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
  return name === '' ? 'tap' : name;
}

function walkRuby(dir: string, out: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry);
    let info: ReturnType<typeof statSync>;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) walkRuby(full, out);
    else if (info.isFile() && entry.toLowerCase().endsWith('.rb')) out.push(full);
  }
}

export interface TapConversion {
  entries: RepoIndexEntry[];
  manifests: Map<string, Manifest>;
  skipped: string[];
  warnings: string[];
}

/** Convert every Casks/**\/*.rb file under a directory (used after unpacking). */
export function convertTapDirectory(
  casksRoot: string,
  options: { arch: TargetArch; macos: number; now: string; home?: string },
): TapConversion {
  const entries: RepoIndexEntry[] = [];
  const manifests = new Map<string, Manifest>();
  const skipped: string[] = [];
  const warnings: string[] = [];
  const declaredConflicts: string[] = [];
  const files: string[] = [];
  walkRuby(casksRoot, files);
  for (const file of files) {
    const token = path.basename(file).replace(/\.rb$/i, '');
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch (err) {
      skipped.push('cask ' + token + ': cannot read: ' + (err as Error).message);
      continue;
    }
    const parsed = parseCaskRuby(source, { arch: options.arch, tokenHint: token });
    if (!parsed.ok || parsed.cask === undefined) {
      skipped.push('cask ' + token + ': ' + (parsed.error ?? 'parse failed'));
      continue;
    }
    for (const note of parsed.unsupported) {
      // A cask declaring conflicts_with is information about the upstream
      // package (surfaced by "mup show"), not a conversion problem: printing
      // one warning per package on every "mup update" is pure noise. Fold all
      // of them into a single line per tap.
      if (note.feature === 'conflicts_with') {
        declaredConflicts.push(token);
        continue;
      }
      warnings.push(token + ': ' + note.feature + ' — ' + note.reason);
    }
    const result = mapCask({
      token,
      id: token,
      cask: parsed.cask,
      options: { arch: options.arch, macos: options.macos, now: options.now, home: options.home },
    });
    if (result.status !== 'ok' || result.package.manifest === undefined) {
      skipped.push('cask ' + token + ': ' + (result.package.reason ?? result.status));
      continue;
    }
    const manifest = result.package.manifest;
    manifests.set(manifest.id, manifest);
    entries.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      manifest: 'manifests/' + manifest.id + '.json',
    });
  }
  if (declaredConflicts.length > 0) {
    warnings.push(
      declaredConflicts.length +
        ' package(s) declare upstream conflicts (not enforced; see "mup show <id>"): ' +
        declaredConflicts.join(', '),
    );
  }
  entries.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  return { entries, manifests, skipped, warnings };
}

function repoMeta(
  name: string,
  repo: RepoConfig,
  previous: RepoMeta | null,
  now: string,
  state: 'ok' | 'error',
  packages: number,
  error?: string,
): RepoMeta {
  const meta: RepoMeta = {
    schemaVersion: 1,
    name,
    path: repo.path,
    kind: 'tap',
    priority: typeof repo.priority === 'number' ? repo.priority : 100,
    addedAt: previous?.addedAt ?? now,
    lastSyncedAt: now,
    state,
  };
  if (state === 'ok') meta.packages = packages;
  if (error !== undefined) meta.error = error;
  return meta;
}

async function fetchTapTarball(
  ref: GithubRepoRef,
  dest: string,
  opts: TapSyncOptions,
): Promise<string | undefined> {
  const branches = ['main', 'master'];
  let lastError: string | undefined;
  for (const branch of branches) {
    const url = 'https://codeload.github.com/' + ref.owner + '/' + ref.repo + '/tar.gz/refs/heads/' + branch;
    try {
      if (opts.fetchTarball !== undefined) {
        await opts.fetchTarball(url, dest);
      } else {
        await acquireArtifact(url, dest, { id: ref.owner + '/' + ref.repo, timeoutMs: opts.timeoutMs ?? 120_000 });
      }
      return branch;
    } catch (err) {
      lastError = (err as Error).message;
      if (existsSync(dest)) rmSync(dest, { force: true });
    }
  }
  throw new MupError(EXIT.VERIFY, 'cannot download tap ' + ref.owner + '/' + ref.repo + ': ' + (lastError ?? 'unknown error'), {
    reason: 'the GitHub tarball could not be fetched from main or master',
    hint: 'check the tap URL and your network connection',
  });
}

/** Unpack a .tar.gz into a temporary directory; returns the directory to clean. */
function unpackTarball(archive: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mup-tap-'));
  const result = runCmd('tar', ['-xzf', archive, '-C', dir], { timeoutMs: 120_000 });
  if (!result.ok) {
    rmSync(dir, { recursive: true, force: true });
    throw new MupError(EXIT.VERIFY, 'cannot unpack tap archive: ' + (result.stderr.trim() || result.errorMessage || 'tar failed'), {
      reason: 'the downloaded tap tarball is not a valid .tar.gz',
    });
  }
  return dir;
}

function findCasksRoot(unpacked: string): string | undefined {
  const candidates = [path.join(unpacked, 'Casks'), path.join(unpacked, 'casks')];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  // The archive has a single top-level directory: look inside it.
  try {
    for (const entry of readdirSync(unpacked)) {
      const full = path.join(unpacked, entry);
      for (const name of ['Casks', 'casks']) {
        const nested = path.join(full, name);
        if (existsSync(nested)) return nested;
      }
    }
  } catch {
    /* fall through */
  }
  return undefined;
}

/** Sync one GitHub Cask tap into the normal native-source layout. */
export async function syncTapRepo(root: string, repo: RepoConfig, opts: TapSyncOptions = {}): Promise<SyncResult> {
  const paths = rootPaths(root);
  const name = repo.name;
  const now = new Date().toISOString();
  const repoDir = path.join(paths.reposDir, name);
  const manifestsDir = path.join(repoDir, 'manifests');
  const metaFile = path.join(repoDir, 'repo.json');
  let previous: RepoMeta | null = null;
  try {
    previous = JSON.parse(readFileSync(metaFile, 'utf8')) as RepoMeta;
  } catch {
    previous = null;
  }

  const ref = githubRepoRef(repo.path) ?? tapShorthand(repo.path);
  if (ref === undefined) {
    ensureDir(repoDir);
    const meta = repoMeta(name, repo, previous, now, 'error', 0, 'not a GitHub tap URL: ' + repo.path);
    atomicWriteJson(metaFile, meta);
    return { meta, packages: 0, skipped: [], warnings: [meta.error as string] };
  }

  const workDir = mkdtempSync(path.join(os.tmpdir(), 'mup-tap-src-'));
  const archive = path.join(workDir, 'tap.tar.gz');
  let unpacked: string | undefined;
  try {
    await fetchTapTarball(ref, archive, opts);
    unpacked = unpackTarball(archive);
    const casksRoot = findCasksRoot(unpacked);
    if (casksRoot === undefined) {
      throw new MupError(EXIT.RUNTIME, 'tap ' + ref.owner + '/' + ref.repo + ' has no Casks directory', {
        reason: 'a Cask tap must contain Casks/**/*.rb',
        hint: 'check that the repository is a Homebrew tap',
      });
    }
    const osMajor = Number((opts.osVersion ?? '').split('.')[0]);
    const macos = Number.isFinite(osMajor) && osMajor > 0 ? osMajor : 26;
    const conversion = convertTapDirectory(casksRoot, {
      arch: opts.hostArch === 'arm64' ? 'arm64' : 'x86_64',
      macos,
      now,
      home: opts.home,
    });

    ensureDir(manifestsDir);
    // Replace the previous copy entry by entry; a package that disappeared from
    // the tap is removed after the new copy is written.
    const keep = new Set<string>();
    for (const [id, manifest] of conversion.manifests) {
      atomicWriteFile(path.join(manifestsDir, id + '.json'), JSON.stringify(manifest, null, 2) + '\n', 0o644);
      keep.add(id);
    }
    if (existsSync(manifestsDir)) {
      for (const entry of readdirSync(manifestsDir)) {
        if (!entry.endsWith('.json')) continue;
        if (keep.has(entry.slice(0, -5))) continue;
        rmSync(path.join(manifestsDir, entry), { force: true });
      }
    }
    const index: RepoIndex = { schemaVersion: 1, packages: conversion.entries };
    atomicWriteJson(path.join(repoDir, 'index.json'), index);
    const meta = repoMeta(name, repo, previous, now, 'ok', conversion.entries.length);
    atomicWriteJson(metaFile, meta);
    return {
      meta,
      packages: conversion.entries.length,
      skipped: conversion.skipped,
      warnings: conversion.warnings,
    };
  } catch (err) {
    if (err instanceof MupError && err.code === EXIT.VERIFY) {
      ensureDir(repoDir);
      const meta = repoMeta(name, repo, previous, now, 'error', 0, err.message);
      atomicWriteJson(metaFile, meta);
      return { meta, packages: 0, skipped: [], warnings: [err.message] };
    }
    ensureDir(repoDir);
    const meta = repoMeta(name, repo, previous, now, 'error', 0, (err as Error).message);
    atomicWriteJson(metaFile, meta);
    return { meta, packages: 0, skipped: [], warnings: [(err as Error).message] };
  } finally {
    if (unpacked !== undefined) rmSync(unpacked, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
  }
}
