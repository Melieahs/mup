/**
 * config.json handling (requirements section 3.2, A8).
 *
 * P0 never creates config.json implicitly: read-only commands treat a missing
 * file as the default configuration and must not touch the filesystem. Only
 * repo add/remove write it, through atomicWriteJson. Unknown fields survive a
 * read-modify-write cycle.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Config, RepoConfig } from '../types.js';
import { EXIT, MupError } from './errors.js';
import { atomicWriteJson, ensureDir } from './atomic.js';
import { expandTilde, homeDir, isUnder, resolveRoot, rootPaths, type RootPaths } from './paths.js';

export const DEFAULT_INSTALL_DIR = '~/Applications';

export function defaultConfig(): Config {
  return {
    schemaVersion: 1,
    install: { dir: DEFAULT_INSTALL_DIR },
    repos: [],
  };
}

function corrupt(filePath: string, detail: string): MupError {
  return new MupError(EXIT.RUNTIME, 'corrupt config file: ' + filePath, {
    reason: detail,
    hint: 'fix or delete the file; mup falls back to the default configuration only when it is absent',
  });
}

/** Parse and structurally validate a config object. Unknown fields are kept. */
export function validateConfig(value: unknown, filePath = 'config.json'): Config {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw corrupt(filePath, 'top level must be a JSON object');
  }
  const obj = value as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw corrupt(filePath, 'schemaVersion must be 1 (found ' + JSON.stringify(obj.schemaVersion) + ')');
  }
  const install = obj.install;
  if (install === null || typeof install !== 'object' || Array.isArray(install)) {
    throw corrupt(filePath, 'install must be an object');
  }
  const installDir = (install as Record<string, unknown>).dir;
  if (typeof installDir !== 'string' || installDir.trim() === '') {
    throw corrupt(filePath, 'install.dir must be a non-empty string');
  }
  // requirements section 3.2: install.dir must resolve inside $HOME, exactly
  // like manifest V8. A config pointing outside $HOME (or outside an absolute
  // path) must be rejected with exit 1 instead of installing anywhere.
  const home = homeDir();
  const expanded = expandTilde(installDir);
  if (!path.isAbsolute(expanded) || !isUnder(home, path.resolve(expanded))) {
    throw corrupt(filePath, 'install.dir must be an absolute path inside $HOME: ' + installDir);
  }
  const repos = obj.repos;
  if (!Array.isArray(repos)) {
    throw corrupt(filePath, 'repos must be an array');
  }
  const seen = new Set<string>();
  repos.forEach((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw corrupt(filePath, 'repos[' + index + '] must be an object');
    }
    const repo = entry as Record<string, unknown>;
    if (typeof repo.name !== 'string' || repo.name === '') {
      throw corrupt(filePath, 'repos[' + index + '].name must be a non-empty string');
    }
    if (repo.kind !== 'native' && repo.kind !== 'cask' && repo.kind !== 'tap') {
      throw corrupt(filePath, 'repos[' + index + '].kind must be "native", "cask" or "tap"');
    }
    if (typeof repo.path !== 'string' || repo.path === '') {
      throw corrupt(filePath, 'repos[' + index + '].path must be a non-empty string');
    }
    if (seen.has(repo.name as string)) {
      throw corrupt(filePath, 'duplicate repo name: ' + String(repo.name));
    }
    seen.add(repo.name as string);
  });
  const security = obj.security;
  if (security !== undefined) {
    if (security === null || typeof security !== 'object' || Array.isArray(security)) {
      throw corrupt(filePath, 'security must be an object');
    }
    const allowInsecureHttp = (security as Record<string, unknown>).allowInsecureHttp;
    if (allowInsecureHttp !== undefined && typeof allowInsecureHttp !== 'boolean') {
      throw corrupt(filePath, 'security.allowInsecureHttp must be a boolean');
    }
  }
  return obj as unknown as Config;
}

/**
 * P1: plain http artifacts are allowed only when config.json opts in
 * (security.allowInsecureHttp). The manifest itself still comes from the
 * source (https), and the sha256 in it is verified after download, so a LAN
 * http mirror cannot silently substitute a different binary.
 */
export function allowInsecureHttp(config: Config): boolean {
  return config.security?.allowInsecureHttp === true;
}

export interface LoadedConfig {
  config: Config;
  path: string;
  exists: boolean;
}

/** Load config.json; a missing file yields the default config (exists: false). */
export function loadConfig(root: string = resolveRoot()): LoadedConfig {
  const paths: RootPaths = rootPaths(root);
  const filePath = paths.configFile;
  if (!existsSync(filePath)) {
    return { config: defaultConfig(), path: filePath, exists: false };
  }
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
  return { config: validateConfig(parsed, filePath), path: filePath, exists: true };
}

/** Write config.json atomically, creating $MUP_ROOT if needed. */
export function writeConfig(config: Config, root: string = resolveRoot()): void {
  const paths = rootPaths(root);
  ensureDir(paths.root);
  atomicWriteJson(paths.configFile, config);
}

/** Resolve the configured install directory to an absolute path (~ expanded). */
export function installDirOf(config: Config): string {
  // Reuse the shared tilde expansion so "~user/..." is not silently treated as
  // $HOME and every caller agrees with manifest V8's interpretation.
  return path.resolve(expandTilde(config.install.dir));
}

/** Add or replace a repo entry, preserving unknown fields at every level. */
export function upsertRepo(config: Config, entry: RepoConfig): Config {
  const repos = config.repos.filter((repo) => repo.name !== entry.name);
  repos.push(entry);
  return { ...config, repos };
}

/** Remove a repo by name; returns null when it was not configured. */
export function removeRepo(config: Config, name: string): Config | null {
  const repos = config.repos.filter((repo) => repo.name !== name);
  if (repos.length === config.repos.length) return null;
  return { ...config, repos };
}
