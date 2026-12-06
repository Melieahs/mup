/**
 * repo add / repo list / repo remove (requirements 5.9).
 *
 * P0 only accepts local native sources: an absolute directory or a file://
 * URL. Tap shorthand (owner/repo) is a usage error (2), an invalid source is a
 * runtime error (1) and must not be written to config.json.
 */

import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Config, RepoConfig, RepoMeta } from '../types.js';
import { EXIT, MupError } from '../core/errors.js';
import { loadConfig, removeRepo, upsertRepo, writeConfig } from '../core/config.js';
import { rootPaths } from '../core/paths.js';
import { isHttpsSource, normalizeRepoUrl } from './http-source.js';
import { readSourceIndex, repoSourcePath } from './source-index.js';

const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export function validateRepoName(name: string): void {
  if (!NAME_PATTERN.test(name)) {
    throw new MupError(EXIT.USAGE, 'invalid repository name "' + name + '"', {
      hint: 'use lowercase letters, digits, "-" and "_", starting with a letter or digit',
    });
  }
}

/**
 * Usage-level validation of --path: Tap shorthand and relative paths are (2),
 * plain http is (7) (A9), https is accepted and normalised, every other scheme
 * is (2). A remote source is validated further (index.json) by its first sync,
 * not here.
 */
export function validateRepoPathInput(rawPath: string): void {
  if (rawPath === '') {
    throw new MupError(EXIT.USAGE, 'repo add 需要 --path <dir> 或 https:// URL');
  }
  if (/^https?:\/\//i.test(rawPath)) {
    normalizeRepoUrl(rawPath);
    return;
  }
  if (rawPath.startsWith('file://')) return;
  if (rawPath.includes('://')) {
    throw new MupError(EXIT.USAGE, 'unsupported repository scheme in ' + rawPath, {
      hint: 'P0 supports https:// URLs, local directories and file:// URLs only',
    });
  }
  if (!path.isAbsolute(rawPath)) {
    if (rawPath.includes('/')) {
      throw new MupError(EXIT.USAGE, 'tap shorthand is not supported in P0: ' + rawPath, {
        hint: 'pass --path with an absolute directory, a file:// URL or an https:// URL',
      });
    }
    throw new MupError(EXIT.USAGE, 'repository path must be absolute, a file:// URL or an https:// URL: ' + rawPath, {
      hint: 'pass --path with an absolute directory, a file:// URL or an https:// URL',
    });
  }
}

/** Normalise the stored repo path: https URLs lose the trailing slash. */
export function normalizeRepoSourcePath(rawPath: string): string {
  if (/^https?:\/\//i.test(rawPath)) return normalizeRepoUrl(rawPath);
  return rawPath;
}

export interface RepoAddInput {
  name: string;
  path: string;
  priority?: number;
  /** "tap" for a GitHub Cask tap; a tap is converted on sync, not read here. */
  kind?: 'native' | 'tap';
}

/** Validate the source, then persist config.json; returns the new entry. */
export function repoAdd(root: string, input: RepoAddInput): RepoConfig {
  validateRepoName(input.name);
  validateRepoPathInput(input.path);
  const priority = input.priority ?? 100;
  if (!Number.isInteger(priority) || priority < 0) {
    throw new MupError(EXIT.USAGE, 'invalid --priority "' + String(input.priority) + '"', {
      hint: 'use a non-negative integer (default 100)',
    });
  }
  const storedPath = normalizeRepoSourcePath(input.path);
  const kind = input.kind ?? 'native';
  if (kind === 'tap') {
    // A tap is fetched and converted by its first sync (mup repo add reports a
    // warning and keeps the registration when that fails), so there is no local
    // index.json to validate here.
  } else if (!isHttpsSource(storedPath)) {
    const resolved = repoSourcePath(storedPath);
    if (!existsSync(resolved)) {
      throw new MupError(EXIT.RUNTIME, 'invalid repository at ' + storedPath + ': directory not found', {
        hint: 'pass --path with an absolute directory or a file:// URL',
      });
    }
    // Validates directory/index.json/manifest containment; throws (1) on
    // failure before config.json is touched. A remote source is validated by
    // its first sync: repo add reports a warning and keeps the registration.
    readSourceIndex(storedPath);
  }

  const { config } = loadConfig(root);
  if (config.repos.some((entry) => entry.name === input.name)) {
    throw new MupError(EXIT.RUNTIME, 'repo "' + input.name + '" already exists', {
      hint: 'run "mup repo list" or remove it first',
    });
  }
  const entry: RepoConfig = {
    name: input.name,
    kind,
    path: storedPath,
    priority,
    enabled: true,
  };
  const updated = upsertRepo(config, entry);
  writeConfig(updated, root);
  return entry;
}

export interface RepoListEntry {
  name: string;
  kind: string;
  path: string;
  priority: number;
  enabled: boolean;
  state: string;
  lastSyncedAt: string | null;
}

function readRepoMeta(root: string, name: string): RepoMeta | null {
  const filePath = path.join(rootPaths(root).reposDir, name, 'repo.json');
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as RepoMeta;
    if (parsed !== null && typeof parsed === 'object' && typeof parsed.state === 'string') return parsed;
    return null;
  } catch {
    return null;
  }
}

/** Read-only listing; never creates directories or files. */
export function repoList(root: string): { config: Config; repos: RepoListEntry[] } {
  const { config } = loadConfig(root);
  const repos = config.repos.map((entry) => {
    const meta = readRepoMeta(root, entry.name);
    return {
      name: entry.name,
      kind: entry.kind,
      path: entry.path,
      priority: typeof entry.priority === 'number' ? entry.priority : 100,
      enabled: entry.enabled !== false,
      state: meta?.state ?? 'never',
      lastSyncedAt: meta?.lastSyncedAt ?? null,
    };
  });
  return { config, repos };
}

/** Remove a configured repo and its synced copy; installed packages untouched. */
export function repoRemove(root: string, name: string): void {
  const { config } = loadConfig(root);
  const updated = removeRepo(config, name);
  if (updated === null) {
    throw new MupError(EXIT.NOT_FOUND, 'repo "' + name + '" not found', {
      hint: 'run "mup repo list" to see configured repositories',
    });
  }
  writeConfig(updated, root);
  const repoDir = path.join(rootPaths(root).reposDir, name);
  try {
    rmSync(repoDir, { recursive: true, force: true });
  } catch {
    /* the config entry is gone; a stale copy must not fail the command */
  }
}
