/**
 * Merged package index ($MUP_ROOT/index/index.json, requirements section 3.4).
 *
 * Every source keeps its own copy under repos/<name>/index.json; the merged
 * index selects one entry per id with the D10 precedence:
 *   higher priority -> source named "official" -> newer lastSyncedAt.
 * Overridden candidates stay visible through repos/<name>/index.json so that
 * show can list all sources.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { GlobalIndex, GlobalIndexEntry, RepoIndex, RepoIndexEntry } from '../types.js';
import { EXIT, MupError } from '../core/errors.js';
import { atomicWriteJson, ensureDir } from '../core/atomic.js';
import { rootPaths } from '../core/paths.js';

function corrupt(filePath: string, detail: string): MupError {
  return new MupError(EXIT.RUNTIME, 'corrupt index: ' + filePath, {
    reason: detail,
    hint: 'delete the file and run "mup update" to rebuild the index',
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Read the merged index; a missing file yields null (search/show handle that). */
export function readGlobalIndex(root: string): GlobalIndex | null {
  const filePath = rootPaths(root).indexPath;
  if (!existsSync(filePath)) return null;
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw corrupt(filePath, (err as Error).message);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw corrupt(filePath, (err as Error).message);
  }
  if (!isObject(parsed)) throw corrupt(filePath, 'top level must be a JSON object');
  if (parsed.schemaVersion !== 1) throw corrupt(filePath, 'schemaVersion must be 1');
  if (!isObject(parsed.packages)) throw corrupt(filePath, 'packages must be an object');
  return parsed as unknown as GlobalIndex;
}

export interface SourceCandidate {
  name: string;
  priority: number;
  lastSyncedAt?: string;
  entries: RepoIndexEntry[];
}

export interface MergedIndex {
  packages: Record<string, GlobalIndexEntry>;
  warnings: string[];
}

function prefers(candidate: SourceCandidate, current: SourceCandidate): boolean {
  if (candidate.priority !== current.priority) return candidate.priority > current.priority;
  const candidateOfficial = candidate.name === 'official';
  const currentOfficial = current.name === 'official';
  if (candidateOfficial !== currentOfficial) return candidateOfficial;
  return (candidate.lastSyncedAt ?? '') > (current.lastSyncedAt ?? '');
}

/** Apply D10 across all source candidates; warnings describe overridden entries. */
export function mergeIndexes(candidates: SourceCandidate[]): MergedIndex {
  const winners = new Map<string, { candidate: SourceCandidate; entry: RepoIndexEntry }>();
  const overridden: string[] = [];
  for (const candidate of candidates) {
    for (const entry of candidate.entries) {
      const current = winners.get(entry.id);
      if (current === undefined) {
        winners.set(entry.id, { candidate, entry });
        continue;
      }
      if (prefers(candidate, current.candidate)) {
        overridden.push(
          'repo "' + current.candidate.name + '" entry ' + entry.id + ' is overridden by "' + candidate.name + '"',
        );
        winners.set(entry.id, { candidate, entry });
      } else {
        overridden.push(
          'repo "' + candidate.name + '" entry ' + entry.id + ' is overridden by "' + current.candidate.name + '"',
        );
      }
    }
  }
  const packages: Record<string, GlobalIndexEntry> = {};
  for (const [id, winner] of winners) {
    packages[id] = {
      id,
      name: winner.entry.name,
      version: winner.entry.version,
      source: winner.candidate.name,
      priority: winner.candidate.priority,
      manifestPath: path.posix.join('repos', winner.candidate.name, 'manifests', id + '.json'),
    };
  }
  return { packages, warnings: overridden };
}

/** Write the merged index atomically (creates index/ only for mutating callers). */
export function writeGlobalIndex(root: string, packages: Record<string, GlobalIndexEntry>): GlobalIndex {
  const paths = rootPaths(root);
  ensureDir(paths.indexDir);
  const index: GlobalIndex = { schemaVersion: 1, generatedAt: new Date().toISOString(), packages };
  atomicWriteJson(paths.indexPath, index);
  return index;
}

/** Read repos/<name>/index.json for every synced repo (used by show Sources). */
export function readRepoIndexes(root: string): Map<string, RepoIndex> {
  const reposDir = rootPaths(root).reposDir;
  const result = new Map<string, RepoIndex>();
  let entries: string[];
  try {
    entries = readdirSync(reposDir);
  } catch {
    return result;
  }
  for (const name of entries) {
    const filePath = path.join(reposDir, name, 'index.json');
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as RepoIndex;
      if (isObject(parsed) && Array.isArray(parsed.packages)) result.set(name, parsed);
    } catch {
      /* a damaged per-repo copy must not break read-only commands */
    }
  }
  return result;
}
