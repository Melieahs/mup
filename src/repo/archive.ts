/**
 * Version archive next to a native source.
 *
 * A source that wants to keep old versions publishes a sibling directory:
 *
 *   https://host/.../mup-packages/main/source/   (index.json, manifests/<id>.json)
 *   https://host/.../mup-packages/main/archive/  (index.json, manifests/<id>/<version>.json)
 *
 * The archive index is the source index's sibling: { schemaVersion: 1,
 * packages: [{ id, versions }] }. Everything fetched is cached under
 * repos/<name>/ so a second install of the same version does not hit the
 * network again. A source without a "/source" suffix has no archive; callers
 * fall back to the current version and warn.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile, ensureDir } from '../core/atomic.js';
import { EXIT, MupError } from '../core/errors.js';
import { rootPaths } from '../core/paths.js';
import { sortByVersionDesc, VERSION_PATTERN } from '../core/version.js';
import { ID_PATTERN } from './source-index.js';
import {
  fetchTextFile,
  INDEX_MAX_BYTES,
  MANIFEST_MAX_BYTES,
  type FetchTextFileOptions,
} from './http-source.js';

export interface ArchiveIndexEntry {
  id: string;
  versions: string[];
}

export interface ArchiveIndex {
  schemaVersion: 1;
  packages: ArchiveIndexEntry[];
}

/**
 * The archive directory for a source, or null when the source URL has no
 * "/source" suffix (nothing is known about a sibling archive then).
 */
export function archiveBaseFor(repoPath: string): string | null {
  let base = repoPath;
  if (base.startsWith('file://')) base = fileURLToPath(base);
  base = base.replace(/\/+$/, '');
  if (!base.endsWith('/source')) return null;
  return base.slice(0, -'/source'.length) + '/archive';
}

function invalidArchive(where: string, why: string): MupError {
  return new MupError(EXIT.RUNTIME, 'invalid archive index at ' + where + ': ' + why, {
    reason: 'the archive index does not match schemaVersion 1',
    hint: 'fix the archive index published by the source owner',
  });
}

export function parseArchiveIndex(text: string, where: string): ArchiveIndex {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw invalidArchive(where, 'not valid JSON (' + (err as Error).message + ')');
  }
  if (raw === null || typeof raw !== 'object') throw invalidArchive(where, 'not a JSON object');
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== 1) throw invalidArchive(where, 'schemaVersion must be 1');
  if (!Array.isArray(record.packages)) throw invalidArchive(where, 'packages must be an array');
  const packages: ArchiveIndexEntry[] = [];
  for (const entry of record.packages) {
    if (entry === null || typeof entry !== 'object') throw invalidArchive(where, 'a packages entry is not an object');
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || !ID_PATTERN.test(item.id)) {
      throw invalidArchive(where, 'a packages entry has an invalid id');
    }
    if (!Array.isArray(item.versions)) throw invalidArchive(where, 'versions of "' + item.id + '" must be an array');
    const versions: string[] = [];
    for (const version of item.versions) {
      if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
        throw invalidArchive(where, 'versions of "' + item.id + '" contain an invalid version');
      }
      versions.push(version);
    }
    packages.push({ id: item.id, versions });
  }
  return { schemaVersion: 1, packages };
}

/** Archived versions of one package, newest first and deduplicated. */
export function archivedVersions(index: ArchiveIndex | null, id: string): string[] {
  if (index === null) return [];
  const entry = index.packages.find((item) => item.id === id);
  if (entry === undefined) return [];
  const unique = [...new Set(entry.versions)];
  return sortByVersionDesc(unique, (version) => version);
}

export interface ArchiveCache {
  /** repos/<name> */
  dir: string;
  /** repos/<name>/archive-index.json */
  indexFile: string;
  /** repos/<name>/archive/manifests/<id>/<version>.json */
  manifestFile(id: string, version: string): string;
}

export function archiveCacheFor(root: string, repoName: string): ArchiveCache {
  const dir = path.join(rootPaths(root).reposDir, repoName);
  return {
    dir,
    indexFile: path.join(dir, 'archive-index.json'),
    manifestFile: (id, version) => path.join(dir, 'archive', 'manifests', id, version + '.json'),
  };
}

export interface ArchiveFetchOptions {
  timeoutMs?: number;
}

function fetchFailure(url: string, status: number, label: string): MupError {
  return new MupError(EXIT.VERIFY, 'failed to fetch ' + label + ' ' + url + ': HTTP ' + String(status), {
    reason: 'the archive could not be fetched',
    hint: 'check the URL and that the archive is publicly readable',
  });
}

/**
 * Read (and cache) the archive index of a source. Returns null when the
 * source has no archive, or when the archive publishes no index (404).
 */
export async function loadArchiveIndex(
  repoPath: string,
  cacheFile: string,
  opts: ArchiveFetchOptions = {},
): Promise<ArchiveIndex | null> {
  if (existsSync(cacheFile)) {
    return parseArchiveIndex(readFileSync(cacheFile, 'utf8'), cacheFile);
  }
  const base = archiveBaseFor(repoPath);
  if (base === null) return null;
  if (base.startsWith('https://')) {
    const url = base + '/index.json';
    const fetchOptions: FetchTextFileOptions = {
      maxBytes: INDEX_MAX_BYTES,
      label: 'archive index',
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    };
    const result = await fetchTextFile(url, fetchOptions);
    if (result.status === 404) return null;
    if (result.status !== 200) throw fetchFailure(url, result.status, 'archive index');
    const index = parseArchiveIndex(result.text, url);
    ensureDir(path.dirname(cacheFile));
    atomicWriteFile(cacheFile, result.text);
    return index;
  }
  const localFile = path.join(base, 'index.json');
  if (!existsSync(localFile)) return null;
  const text = readFileSync(localFile, 'utf8');
  const index = parseArchiveIndex(text, localFile);
  ensureDir(path.dirname(cacheFile));
  atomicWriteFile(cacheFile, text);
  return index;
}

function missingManifest(id: string, version: string): MupError {
  return new MupError(EXIT.NOT_FOUND, 'archive manifest for "' + id + '" version ' + version + ' is missing', {
    reason: 'the archive index lists this version but the archive has no manifest for it',
    hint: 'pick another version with "mup upgrade ' + id + '@<version>" or install the current version',
  });
}

/**
 * Read (and cache) one archived manifest. The returned path can be passed
 * straight to loadManifest.
 */
export async function ensureArchivedManifest(
  repoPath: string,
  id: string,
  version: string,
  cacheFile: string,
  opts: ArchiveFetchOptions = {},
): Promise<string> {
  if (existsSync(cacheFile)) return cacheFile;
  const base = archiveBaseFor(repoPath);
  if (base === null) throw missingManifest(id, version);
  if (base.startsWith('https://')) {
    const url = base + '/manifests/' + encodeURIComponent(id) + '/' + encodeURIComponent(version) + '.json';
    const fetchOptions: FetchTextFileOptions = {
      maxBytes: MANIFEST_MAX_BYTES,
      label: 'archive manifest',
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    };
    const result = await fetchTextFile(url, fetchOptions);
    if (result.status === 404) throw missingManifest(id, version);
    if (result.status !== 200) throw fetchFailure(url, result.status, 'archive manifest');
    ensureDir(path.dirname(cacheFile));
    atomicWriteFile(cacheFile, result.text);
    return cacheFile;
  }
  const localFile = path.join(base, 'manifests', id, version + '.json');
  if (!existsSync(localFile)) throw missingManifest(id, version);
  const text = readFileSync(localFile, 'utf8');
  ensureDir(path.dirname(cacheFile));
  atomicWriteFile(cacheFile, text);
  return cacheFile;
}
