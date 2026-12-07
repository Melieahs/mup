/**
 * $MUP_ROOT layout and path safety helpers.
 *
 * Root resolution order (requirements section 3.1): explicit argument, then the
 * MUP_ROOT environment variable, then ~/.mup. HOME comes from process.env so
 * tests can isolate the whole layout without touching the real home directory
 * (architecture risk R6); os.homedir() is deliberately not used.
 */

import path from 'node:path';
import { EXIT, MupError } from './errors.js';

/** process.env.HOME or a RUNTIME error. */
export function homeDir(): string {
  const home = process.env.HOME;
  if (!home) {
    throw new MupError(EXIT.RUNTIME, 'HOME is not set', {
      reason: 'mup needs HOME to locate ~/.mup and the default install directory',
      hint: 'export HOME=/Users/<you> and retry',
    });
  }
  return home;
}

/** Expand a leading ~ or ~/ to the current HOME. Other strings pass through. */
export function expandTilde(input: string): string {
  if (input === '~') return homeDir();
  if (input.startsWith('~/')) return path.join(homeDir(), input.slice(2));
  return input;
}

/** Absolute $MUP_ROOT: argument > MUP_ROOT env > ~/.mup. */
export function resolveRoot(root?: string): string {
  const raw = root ?? process.env.MUP_ROOT ?? path.join(homeDir(), '.mup');
  return path.resolve(expandTilde(raw));
}

/** Every path mup derives from $MUP_ROOT (requirements section 3.2). */
export interface RootPaths {
  root: string;
  configFile: string;
  reposDir: string;
  indexDir: string;
  indexPath: string;
  cacheDir: string;
  backupsDir: string;
  stateDir: string;
  stateFile: string;
  locksDir: string;
  lockFile: string;
}

export function rootPaths(root: string = resolveRoot()): RootPaths {
  const abs = path.resolve(root);
  return {
    root: abs,
    configFile: path.join(abs, 'config.json'),
    reposDir: path.join(abs, 'repos'),
    indexDir: path.join(abs, 'index'),
    indexPath: path.join(abs, 'index', 'index.json'),
    cacheDir: path.join(abs, 'cache'),
    backupsDir: path.join(abs, 'backups'),
    stateDir: path.join(abs, 'state'),
    stateFile: path.join(abs, 'state', 'installed.json'),
    locksDir: path.join(abs, 'locks'),
    lockFile: path.join(abs, 'locks', 'state.lock'),
  };
}

/** True when child equals parent or lives inside it (pure lexical, resolved). */
export function isUnder(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/**
 * V9 / remove safety: absolute system locations and any traversal segment are
 * unsafe. Checked on the raw string first (so "a/../../etc" is caught even
 * though normalize would collapse it), then on the normalized form.
 */
const UNSAFE_PREFIXES = ['/System', '/usr', '/bin', '/sbin', '/etc', '/Applications'];

export function isUnsafePath(candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0) return true;
  const rawSegments = candidate.split('/');
  if (rawSegments.includes('..')) return true;
  // ~/Library/... and other home-relative paths are safe P0 purge targets. A
  // bare "~" is the home directory itself and must never pass as safe.
  if (candidate.startsWith('~/')) return false;
  if (!candidate.startsWith('/')) return true;
  const normalized = path.posix.normalize(candidate);
  if (normalized === '/') return true;
  if (normalized.split('/').includes('..')) return true;
  for (const prefix of UNSAFE_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(prefix + '/')) return true;
  }
  return false;
}
