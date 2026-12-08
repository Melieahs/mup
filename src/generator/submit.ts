/**
 * mup-gen --submit: push a generated manifest to the mup-packages manual/
 * channel as a single-commit pull request via the GitHub REST API
 * (docs/submit-channel.md).
 *
 * This module is deliberately self-contained: runGenerator keeps the t50
 * behaviour (write into a local checkout and print git commands); wiring this
 * module into the CLI is a separate task. Everything is callable directly and
 * every failure is a MupError with a cli-spec exit code.
 *
 * Release-order note: mup-packages source/ is rebuilt by CI (sync-casks);
 * manual manifests are merged on top by the build step, so they are never
 * overwritten. See docs/submit-channel.md and scripts/merge-manual.mjs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXIT, MupError } from '../core/errors.js';
import { compareManifestText, serializeManifest, validateForEmit } from './emit.js';
import type { Manifest } from '../types.js';
import type { GenDeps } from './types.js';

/** Default target repository for manual submissions. */
export const DEFAULT_SUBMIT_REPO = 'Melieahs/mup-packages';
const API_BASE = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const API_TIMEOUT_MS = 30_000;

export interface SubmitOptions {
  /** owner/name of the mup-packages repository. */
  repo?: string;
  /** Head branch; defaults to manual/<id>. */
  branch?: string;
  /** Base branch; defaults to main. */
  base?: string;
  /** Preview only: no network call is made. */
  dryRun?: boolean;
  /** Required for a real submission (the -y contract). */
  yes?: boolean;
  /** Pull request body; defaults to a generated-by line. */
  prBody?: string;
}

export interface SubmitFile {
  /** Repository-relative path. */
  path: string;
  action: 'create' | 'update' | 'unchanged';
}

export interface SubmitResult {
  dryRun: boolean;
  repo: string;
  branch: string;
  base: string;
  files: SubmitFile[];
  /** The manifest is already on the base branch with identical bytes. */
  alreadyPresent?: boolean;
  commitSha?: string;
  prUrl?: string;
  prNumber?: number;
}

export interface SubmitDeps extends GenDeps {
  /** Injectable environment for tests; defaults to process.env. */
  env?: Record<string, string | undefined>;
}

function readCredentialToken(home: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, '.mup', 'credentials.json'), 'utf8'));
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const github = (parsed as Record<string, unknown>).github;
      if (github !== null && typeof github === 'object' && !Array.isArray(github)) {
        const token = (github as Record<string, unknown>).token;
        if (typeof token === 'string' && token.trim() !== '') return token;
      }
    }
  } catch {
    // absent or unreadable credentials file falls through to the missing-token error
  }
  return undefined;
}

/**
 * Token resolution order: MUP_GITHUB_TOKEN -> ~/.mup/credentials.json
 * (github.token) -> MupError with exit code 5 (EXIT.CANCELLED: permission
 * denied).
 */
export function resolveSubmitToken(deps: SubmitDeps): string {
  const env = deps.env ?? process.env;
  const fromEnv = typeof env.MUP_GITHUB_TOKEN === 'string' ? env.MUP_GITHUB_TOKEN.trim() : '';
  if (fromEnv !== '') return fromEnv;
  const fromFile = readCredentialToken(deps.home);
  if (fromFile !== undefined) return fromFile;
  throw new MupError(EXIT.CANCELLED, 'no GitHub token found for manual submission', {
    hint: 'set MUP_GITHUB_TOKEN, or put {"github": {"token": "ghp_..."}} in ~/.mup/credentials.json',
  });
}

interface GhResponse {
  status: number;
  body: Record<string, unknown>;
  /** Preserved when the GitHub response body was a JSON array. */
  array?: unknown[];
}

async function ghFetch(url: string, init: RequestInit, deps: SubmitDeps, token: string): Promise<GhResponse> {
  const headers: Record<string, string> = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'Content-Type': 'application/json',
    'User-Agent': 'mup-gen',
  };
  const provided = init.headers as Record<string, string> | undefined;
  if (provided !== undefined) {
    for (const [key, value] of Object.entries(provided)) headers[key] = value;
  }
  let response: Response;
  try {
    response = await deps.fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  } catch (err) {
    throw new MupError(EXIT.RUNTIME, 'cannot reach GitHub API: ' + new URL(url).pathname, {
      reason: err instanceof Error ? err.message : String(err),
    });
  }
  const text = await response.text();
  let body: unknown = {};
  try {
    body = text === '' ? {} : JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  let array: unknown[] | undefined;
  if (Array.isArray(body)) {
    // Some endpoints (GET /pulls) return a JSON array; keep it available.
    array = body;
    body = { raw: JSON.stringify(body).slice(0, 200) };
  } else if (body === null || typeof body !== 'object') {
    body = { raw: JSON.stringify(body).slice(0, 200) };
  }
  return { status: response.status, body: body as Record<string, unknown>, array };
}

function apiFail(path: string, response: GhResponse): MupError {
  const message = typeof response.body.message === 'string' ? response.body.message : '';
  return new MupError(EXIT.RUNTIME, 'GitHub API ' + path + ' returned HTTP ' + response.status, {
    reason: message,
    hint: response.status === 401 ? 'the token was rejected; check MUP_GITHUB_TOKEN / ~/.mup/credentials.json' : undefined,
  });
}

function apiUrl(repo: string, apiPath: string, query?: string): string {
  return API_BASE + '/repos/' + repo + apiPath + (query !== undefined ? '?' + query : '');
}

function repoOwner(repo: string): string {
  return repo.split('/')[0] ?? repo;
}

async function getRef(
  repo: string,
  branch: string,
  deps: SubmitDeps,
  token: string,
): Promise<string | null> {
  const path = '/git/ref/heads/' + branch;
  const response = await ghFetch(apiUrl(repo, path), { method: 'GET' }, deps, token);
  if (response.status === 404) return null;
  if (response.status !== 200) throw apiFail(path, response);
  const object = response.body.object;
  if (object === null || typeof object !== 'object' || Array.isArray(object)) {
    throw new MupError(EXIT.RUNTIME, 'GitHub API ' + path + ' returned an unexpected body');
  }
  const sha = (object as Record<string, unknown>).sha;
  if (typeof sha !== 'string' || sha === '') {
    throw new MupError(EXIT.RUNTIME, 'GitHub API ' + path + ' returned an unexpected body');
  }
  return sha;
}

async function getContent(
  repo: string,
  filePath: string,
  ref: string,
  deps: SubmitDeps,
  token: string,
): Promise<Record<string, unknown> | null> {
  const path = '/contents/' + filePath;
  const response = await ghFetch(apiUrl(repo, path, 'ref=' + encodeURIComponent(ref)), { method: 'GET' }, deps, token);
  if (response.status === 404) return null;
  if (response.status !== 200) throw apiFail(path, response);
  return response.body;
}

function decodedContent(body: Record<string, unknown>, filePath: string): string {
  const encoded = typeof body.content === 'string' ? body.content : '';
  const encoding = typeof body.encoding === 'string' ? body.encoding : 'base64';
  if (encoding !== 'base64') {
    throw new MupError(EXIT.RUNTIME, 'manual manifest ' + filePath + ' has unsupported content encoding: ' + encoding);
  }
  return Buffer.from(encoded.replace(/\s/g, ''), 'base64').toString('utf8');
}

async function createBlob(
  repo: string,
  content: string,
  deps: SubmitDeps,
  token: string,
): Promise<string> {
  const path = '/git/blobs';
  const response = await ghFetch(apiUrl(repo, path), {
    method: 'POST',
    body: JSON.stringify({ content: Buffer.from(content, 'utf8').toString('base64'), encoding: 'base64' }),
  }, deps, token);
  if (response.status !== 201) throw apiFail(path, response);
  const sha = response.body.sha;
  if (typeof sha !== 'string') throw new MupError(EXIT.RUNTIME, 'GitHub API ' + path + ' returned no blob sha');
  return sha;
}

async function getCommitTree(
  repo: string,
  commitSha: string,
  deps: SubmitDeps,
  token: string,
): Promise<string> {
  const path = '/git/commits/' + commitSha;
  const response = await ghFetch(apiUrl(repo, path), { method: 'GET' }, deps, token);
  if (response.status !== 200) throw apiFail(path, response);
  const tree = response.body.tree;
  if (tree === null || typeof tree !== 'object' || Array.isArray(tree)) {
    throw new MupError(EXIT.RUNTIME, 'GitHub API ' + path + ' returned no tree');
  }
  const treeSha = (tree as Record<string, unknown>).sha;
  if (typeof treeSha !== 'string') {
    throw new MupError(EXIT.RUNTIME, 'GitHub API ' + path + ' returned no tree sha');
  }
  return treeSha;
}

interface TreeEntry {
  path: string;
  mode: '100644';
  type: 'blob';
  sha: string;
}

async function createTree(
  repo: string,
  baseTreeSha: string,
  entries: TreeEntry[],
  deps: SubmitDeps,
  token: string,
): Promise<string> {
  const path = '/git/trees';
  const response = await ghFetch(apiUrl(repo, path), {
    method: 'POST',
    body: JSON.stringify({ base_tree: baseTreeSha, tree: entries }),
  }, deps, token);
  if (response.status !== 201) throw apiFail(path, response);
  const sha = response.body.sha;
  if (typeof sha !== 'string') throw new MupError(EXIT.RUNTIME, 'GitHub API ' + path + ' returned no tree sha');
  return sha;
}

async function createCommit(
  repo: string,
  message: string,
  treeSha: string,
  parentSha: string,
  deps: SubmitDeps,
  token: string,
): Promise<string> {
  const path = '/git/commits';
  const response = await ghFetch(apiUrl(repo, path), {
    method: 'POST',
    body: JSON.stringify({ message, tree: treeSha, parents: [parentSha] }),
  }, deps, token);
  if (response.status !== 201) throw apiFail(path, response);
  const sha = response.body.sha;
  if (typeof sha !== 'string') throw new MupError(EXIT.RUNTIME, 'GitHub API ' + path + ' returned no commit sha');
  return sha;
}

async function pointBranch(
  repo: string,
  branch: string,
  commitSha: string,
  branchExists: boolean,
  deps: SubmitDeps,
  token: string,
): Promise<void> {
  if (branchExists) {
    const response = await ghFetch(apiUrl(repo, '/git/refs/heads/' + branch), {
      method: 'PATCH',
      body: JSON.stringify({ sha: commitSha, force: false }),
    }, deps, token);
    if (response.status !== 200) throw apiFail('/git/refs/heads/' + branch, response);
    return;
  }
  const response = await ghFetch(apiUrl(repo, '/git/refs'), {
    method: 'POST',
    body: JSON.stringify({ ref: 'refs/heads/' + branch, sha: commitSha }),
  }, deps, token);
  if (response.status !== 201) throw apiFail('/git/refs', response);
}

async function createPullRequest(
  repo: string,
  title: string,
  branch: string,
  base: string,
  body: string,
  deps: SubmitDeps,
  token: string,
): Promise<{ prUrl?: string; prNumber?: number }> {
  const path = '/pulls';
  const response = await ghFetch(apiUrl(repo, path), {
    method: 'POST',
    body: JSON.stringify({ title, head: repoOwner(repo) + ':' + branch, base, body }),
  }, deps, token);
  if (response.status === 201) {
    return { prUrl: typeof response.body.html_url === 'string' ? response.body.html_url : undefined,
      prNumber: typeof response.body.number === 'number' ? response.body.number : undefined };
  }
  if (response.status === 422) {
    // A pull request for this head/base pair may already exist; look it up.
    const query = 'head=' + encodeURIComponent(repoOwner(repo) + ':' + branch) + '&base=' + encodeURIComponent(base) + '&state=open';
    const list = await ghFetch(apiUrl(repo, path, query), { method: 'GET' }, deps, token);
    if (list.status === 200 && Array.isArray(list.array)) {
      const first = list.array[0];
      if (first !== null && typeof first === 'object' && !Array.isArray(first)) {
        const found = first as Record<string, unknown>;
        return {
          prUrl: typeof found.html_url === 'string' ? found.html_url : undefined,
          prNumber: typeof found.number === 'number' ? found.number : undefined,
        };
      }
    }
    return {};
  }
  throw apiFail(path, response);
}

function nextManualIndex(existing: Record<string, unknown>, manifest: Manifest): Record<string, unknown> {
  let packages: unknown[] = [];
  if (Array.isArray(existing.packages)) packages = existing.packages.slice();
  const entry: Record<string, unknown> = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    manifest: 'manifests/' + manifest.id + '.json',
  };
  packages = packages.filter((item) => {
    return !(item !== null && typeof item === 'object' && !Array.isArray(item) &&
      (item as Record<string, unknown>).id === manifest.id);
  });
  packages.push(entry);
  packages.sort((a, b) => {
    const left = a !== null && typeof a === 'object' && !Array.isArray(a) ? String((a as Record<string, unknown>).id ?? '') : '';
    const right = b !== null && typeof b === 'object' && !Array.isArray(b) ? String((b as Record<string, unknown>).id ?? '') : '';
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    ...existing,
    schemaVersion: 1,
    packages,
  };
}

/**
 * Submit one generated manifest to the manual/ channel of the mup-packages
 * repository as a single-commit pull request.
 *
 * Order of operations (no half-written state on failure):
 *  1. local validation (V1-V12) — an invalid manifest never leaves the machine;
 *  2. --dry-run preview (no network call);
 *  3. real submission requires yes:true (-y);
 *  4. one commit (blobs -> tree -> commit -> ref) carries the manifest and,
 *     when manual/index.json already exists on the base branch, its entry;
 *  5. one pull request on top.
 */
export async function submitManual(
  manifest: Manifest,
  options: SubmitOptions = {},
  deps: SubmitDeps,
): Promise<SubmitResult> {
  const repo = options.repo ?? DEFAULT_SUBMIT_REPO;
  const base = options.base ?? 'main';
  const branch = options.branch ?? 'manual/' + manifest.id;
  // Local validation first: an invalid manifest never reaches the network.
  const warnings = validateForEmit(manifest, { id: manifest.id }, deps);
  void warnings;
  const manifestPath = 'manual/manifests/' + manifest.id + '.json';
  const manifestContent = JSON.stringify(manifest, null, 2) + '\n';
  const files: SubmitFile[] = [];

  if (options.dryRun === true) {
    files.push({ path: manifestPath, action: 'create' });
    return { dryRun: true, repo, branch, base, files };
  }

  if (options.yes !== true) {
    throw new MupError(EXIT.CANCELLED, 'refusing to submit without -y', {
      hint: 'use --dry-run to preview, then re-run with -y to confirm',
    });
  }

  const token = resolveSubmitToken(deps);

  // Existing manifest on the base branch?
  const existing = await getContent(repo, manifestPath, base, deps, token);
  if (existing !== null) {
    const decoded = decodedContent(existing, manifestPath);
    if (decoded === manifestContent) {
      return { dryRun: false, repo, branch, base, files: [{ path: manifestPath, action: 'unchanged' }], alreadyPresent: true };
    }
    throw new MupError(EXIT.RUNTIME, 'manual manifest ' + manifestPath + ' already exists on ' + base + ' with different content', {
      hint: 'merge the existing manual manifest by hand or pass another --id',
    });
  }

  // Base head, optional branch head, parent commit tree.
  const baseSha = await getRef(repo, base, deps, token);
  if (baseSha === null) {
    throw new MupError(EXIT.NOT_FOUND, 'base branch not found: ' + base, {
      hint: 'check --base or the --repo value',
    });
  }
  const branchSha = await getRef(repo, branch, deps, token);
  const parentSha = branchSha ?? baseSha;
  const parentTreeSha = await getCommitTree(repo, parentSha, deps, token);

  // Blobs -> tree -> commit -> ref: exactly one commit.
  const treeEntries: TreeEntry[] = [];
  const manifestBlobSha = await createBlob(repo, manifestContent, deps, token);
  treeEntries.push({ path: manifestPath, mode: '100644', type: 'blob', sha: manifestBlobSha });
  files.push({ path: manifestPath, action: branchSha === null ? 'create' : 'update' });

  const indexInfo = await getContent(repo, 'manual/index.json', base, deps, token);
  if (indexInfo !== null) {
    let indexJson: unknown;
    try {
      indexJson = JSON.parse(decodedContent(indexInfo, 'manual/index.json'));
    } catch {
      throw new MupError(EXIT.RUNTIME, 'manual/index.json on ' + base + ' is not valid JSON');
    }
    if (indexJson === null || typeof indexJson !== 'object' || Array.isArray(indexJson)) {
      throw new MupError(EXIT.RUNTIME, 'manual/index.json on ' + base + ' is not a JSON object');
    }
    const nextIndex = nextManualIndex(indexJson as Record<string, unknown>, manifest);
    const indexBlobSha = await createBlob(repo, JSON.stringify(nextIndex, null, 2) + '\n', deps, token);
    treeEntries.push({ path: 'manual/index.json', mode: '100644', type: 'blob', sha: indexBlobSha });
    files.push({ path: 'manual/index.json', action: 'update' });
  }

  const newTreeSha = await createTree(repo, parentTreeSha, treeEntries, deps, token);
  const message = 'manual: add ' + manifest.id + ' ' + manifest.version;
  const commitSha = await createCommit(repo, message, newTreeSha, parentSha, deps, token);
  await pointBranch(repo, branch, commitSha, branchSha !== null, deps, token);

  const pull = await createPullRequest(
    repo,
    message,
    branch,
    base,
    options.prBody ?? 'Generated by mup-gen ' + deps.version + ' (docs/submit-channel.md)',
    deps,
    token,
  );

  return { dryRun: false, repo, branch, base, files, commitSha, ...pull };
}

/** Default target repository for --push (the personal source). */
export const DEFAULT_PUSH_REPO = 'Melieahs/mup-personal';

export interface PushOptions {
  /** owner/name of the source repository; defaults to Melieahs/mup-personal. */
  repo?: string;
  /** Branch to commit on; defaults to main. */
  branch?: string;
  /** Directory that holds the manifests; defaults to "manifests". */
  dir?: string;
  /** Also write/update index.json next to the manifests (default true). */
  index?: boolean;
  /** Overwrite an existing manifest whose content differs. */
  force?: boolean;
  /** Preview only: no network call is made. */
  dryRun?: boolean;
}

export interface PushResult {
  dryRun: boolean;
  repo: string;
  branch: string;
  dir: string;
  files: SubmitFile[];
  warnings: string[];
  /** The manifest on the branch is semantically identical (timestamps ignored). */
  alreadyPresent?: boolean;
  commitSha?: string;
  commitUrl?: string;
}

function normalizePushDir(dir: string): string {
  return dir.replace(/^\/+/, '').replace(/\/+$/, '');
}

/** index.json lives next to the directory that holds the manifests. */
function indexPathFor(dir: string): string {
  const trimmed = normalizePushDir(dir);
  if (trimmed === 'manifests') return 'index.json';
  if (trimmed.endsWith('/manifests')) return trimmed.slice(0, -'/manifests'.length) + '/index.json';
  return trimmed + '/index.json';
}

function nextSourceIndex(
  existing: Record<string, unknown>,
  manifest: Manifest,
  dir: string,
): Record<string, unknown> {
  let packages: unknown[] = Array.isArray(existing.packages) ? existing.packages.slice() : [];
  const entry: Record<string, unknown> = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    manifest: normalizePushDir(dir) + '/' + manifest.id + '.json',
  };
  packages = packages.filter((item) => {
    return !(item !== null && typeof item === 'object' && !Array.isArray(item) &&
      (item as Record<string, unknown>).id === manifest.id);
  });
  packages.push(entry);
  packages.sort((a, b) => {
    const left = a !== null && typeof a === 'object' && !Array.isArray(a) ? String((a as Record<string, unknown>).id ?? '') : '';
    const right = b !== null && typeof b === 'object' && !Array.isArray(b) ? String((b as Record<string, unknown>).id ?? '') : '';
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    ...existing,
    schemaVersion: 1,
    packages,
  };
}

/**
 * Push one generated manifest straight to a source repository's branch
 * (personal use: no pull request, the branch is updated directly).
 *
 * The commit carries the manifest and, unless index:false, the repository
 * index.json entry. Comparison against what is already on the branch strips
 * the volatile timestamps, so a re-run with the same upstream version is a
 * no-op (alreadyPresent) instead of a conflict.
 */
export async function pushSource(
  manifest: Manifest,
  options: PushOptions = {},
  deps: SubmitDeps,
): Promise<PushResult> {
  const repo = options.repo ?? DEFAULT_PUSH_REPO;
  const branch = options.branch ?? 'main';
  const dir = normalizePushDir(options.dir ?? 'manifests');
  const writeIndex = options.index !== false;
  const warnings = validateForEmit(manifest, { id: manifest.id }, deps);
  const content = serializeManifest(manifest);
  const manifestPath = dir + '/' + manifest.id + '.json';
  const indexPath = writeIndex ? indexPathFor(dir) : undefined;
  const files: SubmitFile[] = [];

  if (options.dryRun === true) {
    files.push({ path: manifestPath, action: 'create' });
    if (indexPath !== undefined) files.push({ path: indexPath, action: 'update' });
    return { dryRun: true, repo, branch, dir, files, warnings };
  }

  const token = resolveSubmitToken(deps);
  const baseSha = await getRef(repo, branch, deps, token);
  if (baseSha === null) {
    throw new MupError(EXIT.NOT_FOUND, 'branch not found: ' + repo + '@' + branch, {
      hint: 'check the repository name and --push-branch',
    });
  }
  const parentTreeSha = await getCommitTree(repo, baseSha, deps, token);

  const existing = await getContent(repo, manifestPath, branch, deps, token);
  if (existing !== null) {
    const comparison = compareManifestText(decodedContent(existing, manifestPath), content);
    if (comparison.equivalent && options.force !== true) {
      return {
        dryRun: false,
        repo,
        branch,
        dir,
        files: [{ path: manifestPath, action: 'unchanged' }],
        warnings,
        alreadyPresent: true,
      };
    }
    if (!comparison.equivalent && options.force !== true) {
      const shown = comparison.differences.length > 0 ? comparison.differences.join(', ') : 'content differs';
      throw new MupError(EXIT.RUNTIME, 'manifest already exists with different content: ' + manifestPath, {
        reason: comparison.error ?? shown,
        hint: 're-run with --force to overwrite it',
      });
    }
  }

  const treeEntries: TreeEntry[] = [];
  const manifestBlobSha = await createBlob(repo, content, deps, token);
  treeEntries.push({ path: manifestPath, mode: '100644', type: 'blob', sha: manifestBlobSha });
  files.push({ path: manifestPath, action: existing === null ? 'create' : 'update' });

  if (indexPath !== undefined) {
    const indexFile = await getContent(repo, indexPath, branch, deps, token);
    let indexObject: Record<string, unknown> = { schemaVersion: 1, packages: [] };
    if (indexFile !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(decodedContent(indexFile, indexPath));
      } catch {
        throw new MupError(EXIT.RUNTIME, indexPath + ' on ' + branch + ' is not valid JSON');
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new MupError(EXIT.RUNTIME, indexPath + ' on ' + branch + ' is not a JSON object');
      }
      indexObject = parsed as Record<string, unknown>;
    }
    const nextIndex = nextSourceIndex(indexObject, manifest, dir);
    const indexBlobSha = await createBlob(repo, JSON.stringify(nextIndex, null, 2) + '\n', deps, token);
    treeEntries.push({ path: indexPath, mode: '100644', type: 'blob', sha: indexBlobSha });
    files.push({ path: indexPath, action: indexFile === null ? 'create' : 'update' });
  }

  const newTreeSha = await createTree(repo, parentTreeSha, treeEntries, deps, token);
  const action = existing === null ? 'add' : 'update';
  const message = 'mup-gen: ' + action + ' ' + manifest.id + ' ' + manifest.version;
  const commitSha = await createCommit(repo, message, newTreeSha, baseSha, deps, token);
  await pointBranch(repo, branch, commitSha, true, deps, token);

  return {
    dryRun: false,
    repo,
    branch,
    dir,
    files,
    warnings,
    commitSha,
    commitUrl: 'https://github.com/' + repo + '/commit/' + commitSha,
  };
}
