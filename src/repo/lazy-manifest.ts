/**
 * Lazy manifest fetching for https sources (P0 official source).
 *
 * A large native source (the Cask-derived official source has thousands of
 * manifests) must not be downloaded in full on every update: the index alone
 * is enough for list/search/show metadata, and the manifest of a package is
 * fetched on first use. The fetched file is cached under
 * repos/<name>/manifests/<id>.json, so every later command reads it locally.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import type { RepoIndexEntry } from '../types.js';
import { atomicWriteFile, ensureDir } from '../core/atomic.js';
import { EXIT, MupError } from '../core/errors.js';
import { fetchManifestTexts, isHttpsSource } from './http-source.js';

export interface EnsureManifestOptions {
  /** https request timeout in ms (tests); defaults to http-source's limit */
  timeoutMs?: number;
}

/**
 * Return destPath after making sure the manifest exists locally.
 *
 * Local sources copy every manifest during update, so a missing file means the
 * package is genuinely absent. An https source only syncs its index, so the
 * manifest is fetched here (native layout: manifests/<id>.json) and cached.
 */
export async function ensureRemoteManifest(
  repoPath: string,
  id: string,
  destPath: string,
  opts: EnsureManifestOptions = {},
): Promise<string> {
  if (existsSync(destPath)) return destPath;
  if (!isHttpsSource(repoPath)) {
    throw new MupError(EXIT.NOT_FOUND, 'manifest for "' + id + '" is missing from the synced copy', {
      hint: 'run "mup update" to resync the repository',
    });
  }
  const entry: RepoIndexEntry = { id, name: id, version: '0.0.0', manifest: 'manifests/' + id + '.json' };
  const fetched = await fetchManifestTexts(repoPath, [entry], opts);
  const text = fetched.texts.get(id);
  if (text === undefined) {
    throw new MupError(EXIT.VERIFY, 'cannot fetch manifest for "' + id + '"', {
      reason: fetched.skipped.join('; '),
      hint: 'run "mup update" and retry',
    });
  }
  ensureDir(path.dirname(destPath));
  atomicWriteFile(destPath, text, 0o644);
  return destPath;
}
