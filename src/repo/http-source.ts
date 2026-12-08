/**
 * HTTPS native repository sources (P0 client sync).
 *
 * A remote native source uses exactly the same layout as a local one
 * (index.json plus manifests/<id>.json) served over https. This module owns
 * everything that is specific to the wire: URL normalisation, deterministic
 * repository-name derivation, redirects (https only, same host or a
 * subdomain), timeouts, response-size limits and bounded concurrency when the
 * manifest files are fetched. Failures are MupError so the CLI can print one
 * diagnostic: 7 for anything insecure (plain http), 4 for transport problems,
 * 1 for an invalid index.json, 2 for a malformed URL.
 */

import path from 'node:path';
import type { RepoIndex, RepoIndexEntry } from '../types.js';
import { EXIT, MupError } from '../core/errors.js';
import { ID_PATTERN } from './source-index.js';

/** index.json of a source is small; 8 MiB is already generous. */
export const INDEX_MAX_BYTES = 8 * 1024 * 1024;
/** One manifest is clamped to 4 MiB (requirements 7.3). */
export const MANIFEST_MAX_BYTES = 4 * 1024 * 1024;
/** At most four manifest requests in flight (requirements 7.1). */
export const MANIFEST_CONCURRENCY = 4;
export const HTTP_TIMEOUT_MS = 60_000;
export const HTTP_MAX_REDIRECTS = 5;

export interface FetchRepoIndexOptions {
  timeoutMs?: number;
  etag?: string;
  lastModified?: string;
}

export interface RepoIndexFetchResult {
  index?: RepoIndex;
  notModified: boolean;
  etag?: string;
  lastModified?: string;
}

export interface FetchManifestsOptions {
  timeoutMs?: number;
  concurrency?: number;
}

export interface ManifestFetchResult {
  texts: Map<string, string>;
  skipped: string[];
}

interface FetchTextOptions {
  timeoutMs?: number;
  maxBytes: number;
  etag?: string;
  lastModified?: string;
  label?: string;
}

interface FetchTextResult {
  status: number;
  text: string;
  etag?: string;
  lastModified?: string;
}

/** True when a configured repo path is an https URL (handled by this module). */
export function isHttpsSource(rawPath: string): boolean {
  return typeof rawPath === 'string' && /^https:\/\//i.test(rawPath);
}

/**
 * Normalise and validate a repository URL. The stored value never carries a
 * trailing slash so relative manifest paths can be resolved against it.
 */
export function normalizeRepoUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new MupError(EXIT.USAGE, 'invalid repository URL "' + raw + '"', {
      hint: 'pass an absolute https:// URL',
    });
  }
  if (parsed.protocol === 'http:') {
    throw new MupError(EXIT.UNSUPPORTED, 'insecure repository URL rejected (http); use https', {
      reason: 'P0 only fetches native sources over https',
      hint: 'ask the source maintainer for an https URL, or use a local directory or file:// URL',
    });
  }
  if (parsed.protocol !== 'https:') {
    throw new MupError(EXIT.USAGE, 'unsupported repository scheme "' + parsed.protocol + '" in ' + raw, {
      hint: 'only https:// URLs, absolute directories and file:// URLs are supported',
    });
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new MupError(EXIT.USAGE, 'repository URL must not contain credentials: ' + raw, {
      hint: 'authenticated sources are not supported in P0',
    });
  }
  if (parsed.hostname === '') {
    throw new MupError(EXIT.USAGE, 'repository URL is missing a host: ' + raw);
  }
  parsed.search = '';
  parsed.hash = '';
  let href = parsed.toString();
  while (href.endsWith('/')) href = href.slice(0, -1);
  return href;
}

const TRAILING_SEGMENTS = new Set(['index.json', 'source', 'manifests']);
const BRANCH_SEGMENTS = new Set(['main', 'master']);

/**
 * Derive a stable repository name from a URL: the last path segment, after
 * dropping the conventional layout tail (source/, manifests/, index.json) and
 * a main/master branch segment. github.com/owner/mup-packages/main/source
 * therefore becomes "mup-packages".
 */
export function deriveRepoName(raw: string): string {
  const parsed = new URL(normalizeRepoUrl(raw));
  const segments = parsed.pathname.split('/').filter((segment) => segment !== '');
  const strip = (candidates: Set<string>): void => {
    while (segments.length > 0 && candidates.has(segments[segments.length - 1].toLowerCase())) {
      segments.pop();
    }
  };
  strip(TRAILING_SEGMENTS);
  strip(BRANCH_SEGMENTS);
  const candidate = segments.length > 0 ? segments[segments.length - 1] : parsed.hostname;
  const normalised = candidate
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
  return normalised === '' ? 'repo' : normalised;
}

function invalidRepository(baseUrl: string, detail: string): MupError {
  return new MupError(EXIT.RUNTIME, 'invalid repository at ' + baseUrl + ': ' + detail, {
    reason: 'a native source is an index.json plus manifests/<id>.json served over https',
    hint: 'fix the source index.json or point repo add at a valid source',
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate one index entry; the manifest path must stay inside the source. */
function parseIndexEntry(value: unknown, index: number, baseUrl: string): RepoIndexEntry {
  const at = 'packages[' + index + ']';
  if (!isObject(value)) throw invalidRepository(baseUrl, at + ' must be an object');
  const id = value.id;
  const name = value.name;
  const version = value.version;
  const manifest = value.manifest;
  if (typeof id !== 'string' || id === '') throw invalidRepository(baseUrl, at + '.id must be a non-empty string');
  if (!ID_PATTERN.test(id)) {
    throw invalidRepository(baseUrl, at + '.id must match ' + ID_PATTERN.source + ': ' + id);
  }
  if (typeof name !== 'string' || name === '') throw invalidRepository(baseUrl, at + '.name must be a non-empty string');
  if (typeof version !== 'string' || version === '') {
    throw invalidRepository(baseUrl, at + '.version must be a non-empty string');
  }
  if (typeof manifest !== 'string' || manifest === '') {
    throw invalidRepository(baseUrl, at + '.manifest must be a non-empty string');
  }
  if (manifest.includes('\\')) {
    throw invalidRepository(baseUrl, at + '.manifest must use forward slashes: ' + manifest);
  }
  if (path.posix.isAbsolute(manifest)) {
    throw invalidRepository(baseUrl, at + '.manifest must be relative to the source root: ' + manifest);
  }
  const normalised = path.posix.normalize(manifest);
  if (normalised === '..' || normalised.startsWith('../')) {
    throw invalidRepository(baseUrl, at + '.manifest escapes the source root: ' + manifest);
  }
  return { id, name, version, manifest };
}

/** Parse and validate index.json fetched from a remote source. */
export function parseRepoIndex(text: string, baseUrl: string): RepoIndex {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw invalidRepository(baseUrl, 'index.json is not valid JSON: ' + (err as Error).message);
  }
  if (!isObject(parsed)) throw invalidRepository(baseUrl, 'index.json top level must be an object');
  if (parsed.schemaVersion !== 1) throw invalidRepository(baseUrl, 'index.json schemaVersion must be 1');
  if (!Array.isArray(parsed.packages)) throw invalidRepository(baseUrl, 'index.json packages must be an array');
  const packages = parsed.packages.map((entry, index) => parseIndexEntry(entry, index, baseUrl));
  return { schemaVersion: 1, packages };
}

function headerOf(response: Response, name: string): string | undefined {
  const value = response.headers.get(name);
  return value === null || value === undefined ? undefined : value;
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* a discarded response body has no further use */
  }
}

function transportFailure(url: string, err: unknown, timeoutMs: number): MupError {
  const failure = err as { name?: string; message?: string } | null;
  const timedOut = failure?.name === 'TimeoutError' || failure?.name === 'AbortError';
  const detail = timedOut ? 'timed out after ' + String(timeoutMs) + 'ms' : (failure?.message ?? String(err));
  return new MupError(EXIT.VERIFY, 'failed to fetch ' + url + ': ' + detail, {
    reason: 'the repository could not be fetched',
    hint: 'check the URL, the network connection and that the source is publicly readable',
  });
}

function sameHost(base: string, candidate: string): boolean {
  return candidate === base || candidate.endsWith('.' + base);
}

/**
 * GET one URL as text. Redirects are followed manually so an https source can
 * never be downgraded to http (7) and a redirect can never leave the source
 * host (4). Bodies larger than maxBytes are rejected before they are read.
 */
async function fetchText(startUrl: string, opts: FetchTextOptions): Promise<FetchTextResult> {
  const timeoutMs = opts.timeoutMs ?? HTTP_TIMEOUT_MS;
  const label = opts.label ?? 'response';
  const start = new URL(startUrl);
  let current = start;
  for (let hop = 0; hop <= HTTP_MAX_REDIRECTS; hop += 1) {
    const headers: Record<string, string> = {};
    if (opts.etag !== undefined) headers['If-None-Match'] = opts.etag;
    if (opts.lastModified !== undefined) headers['If-Modified-Since'] = opts.lastModified;
    let response: Response;
    try {
      response = await fetch(current.toString(), {
        redirect: 'manual',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw transportFailure(current.toString(), err, timeoutMs);
    }
    if (response.status === 304) {
      await discardBody(response);
      return {
        status: 304,
        text: '',
        etag: headerOf(response, 'etag'),
        lastModified: headerOf(response, 'last-modified'),
      };
    }
    if (response.status >= 300 && response.status < 400) {
      const location = headerOf(response, 'location');
      await discardBody(response);
      if (location === undefined || location === '') {
        throw new MupError(EXIT.VERIFY, 'failed to fetch ' + current.toString() + ': HTTP ' + String(response.status) + ' without a Location header', {
          reason: label + ' redirect has no target',
        });
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new MupError(EXIT.VERIFY, 'failed to fetch ' + current.toString() + ': invalid redirect target "' + location + '"');
      }
      if (next.protocol !== 'https:') {
        throw new MupError(EXIT.UNSUPPORTED, 'refusing insecure redirect for ' + current.toString() + ' to ' + next.toString(), {
          reason: 'an https source may not redirect to plain http',
          hint: 'use the https URL of the source',
        });
      }
      if (!sameHost(start.hostname, next.hostname)) {
        throw new MupError(EXIT.VERIFY, 'refusing cross-host redirect for ' + current.toString() + ' to ' + next.toString(), {
          reason: 'a source may only redirect within its own host',
        });
      }
      if (hop === HTTP_MAX_REDIRECTS) {
        throw new MupError(EXIT.VERIFY, 'too many redirects while fetching ' + startUrl, {
          reason: 'more than ' + String(HTTP_MAX_REDIRECTS) + ' redirects',
        });
      }
      current = next;
      continue;
    }
    if (response.status !== 200) {
      await discardBody(response);
      return { status: response.status, text: '' };
    }
    const declared = Number(headerOf(response, 'content-length') ?? '');
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      await discardBody(response);
      throw new MupError(EXIT.VERIFY, label + ' at ' + current.toString() + ' is larger than ' + String(opts.maxBytes) + ' bytes', {
        reason: 'response size limit exceeded',
      });
    }
    let text: string;
    try {
      text = await response.text();
    } catch (err) {
      throw transportFailure(current.toString(), err, timeoutMs);
    }
    if (Buffer.byteLength(text, 'utf8') > opts.maxBytes) {
      throw new MupError(EXIT.VERIFY, label + ' at ' + current.toString() + ' is larger than ' + String(opts.maxBytes) + ' bytes', {
        reason: 'response size limit exceeded',
      });
    }
    return {
      status: 200,
      text,
      etag: headerOf(response, 'etag'),
      lastModified: headerOf(response, 'last-modified'),
    };
  }
  throw new MupError(EXIT.VERIFY, 'too many redirects while fetching ' + startUrl);
}

export interface FetchTextFileOptions {
  maxBytes: number;
  timeoutMs?: number;
  label?: string;
}

/**
 * GET one arbitrary text file from an https source. Used for the version
 * archive (archive/index.json and archive/manifests/<id>/<version>.json),
 * which lives next to the source directory but is fetched the same way.
 */
export async function fetchTextFile(
  url: string,
  opts: FetchTextFileOptions,
): Promise<{ status: number; text: string }> {
  const result = await fetchText(url, {
    maxBytes: opts.maxBytes,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.label !== undefined ? { label: opts.label } : {}),
  });
  return { status: result.status, text: result.text };
}

/** Fetch and validate <baseUrl>/index.json (304 returns notModified). */
export async function fetchRepoIndex(baseUrl: string, opts: FetchRepoIndexOptions = {}): Promise<RepoIndexFetchResult> {
  const base = normalizeRepoUrl(baseUrl);
  const indexUrl = base + '/index.json';
  const result = await fetchText(indexUrl, {
    timeoutMs: opts.timeoutMs,
    maxBytes: INDEX_MAX_BYTES,
    etag: opts.etag,
    lastModified: opts.lastModified,
    label: 'index.json',
  });
  if (result.status === 304) {
    return {
      notModified: true,
      etag: result.etag ?? opts.etag,
      lastModified: result.lastModified ?? opts.lastModified,
    };
  }
  if (result.status !== 200) {
    throw new MupError(EXIT.VERIFY, 'failed to fetch ' + indexUrl + ': HTTP ' + String(result.status), {
      reason: 'the repository index request failed',
      hint: 'check the repository URL and that index.json is publicly readable',
    });
  }
  return {
    index: parseRepoIndex(result.text, base),
    notModified: false,
    etag: result.etag,
    lastModified: result.lastModified,
  };
}

/**
 * Resolve one manifest path against the source root and refuse anything that
 * leaves it (absolute URLs, a different origin, ".." above the base path).
 */
function resolveManifestUrl(baseDir: URL, entry: RepoIndexEntry): URL {
  let resolved: URL;
  try {
    resolved = new URL(entry.manifest, baseDir);
  } catch {
    throw new MupError(EXIT.RUNTIME, 'invalid manifest path for "' + entry.id + '": ' + entry.manifest);
  }
  if (resolved.protocol !== 'https:') {
    throw new MupError(EXIT.UNSUPPORTED, 'manifest "' + entry.id + '" resolves to a non-https URL: ' + resolved.toString(), {
      reason: 'manifests must be served from the same https source',
    });
  }
  if (resolved.origin !== baseDir.origin) {
    throw new MupError(EXIT.RUNTIME, 'manifest "' + entry.id + '" escapes the repository (different origin): ' + resolved.toString());
  }
  if (!resolved.pathname.startsWith(baseDir.pathname)) {
    throw new MupError(EXIT.RUNTIME, 'manifest "' + entry.id + '" escapes the repository: ' + resolved.toString());
  }
  return resolved;
}

async function runWithConcurrency(tasks: Array<() => Promise<void>>, limit: number): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const current = next;
      next += 1;
      if (current >= tasks.length) return;
      await tasks[current]();
    }
  };
  const workers: Array<Promise<void>> = [];
  const width = Math.max(1, Math.min(limit, tasks.length));
  for (let index = 0; index < width; index += 1) workers.push(worker());
  await Promise.all(workers);
}

/**
 * Fetch the manifest files referenced by an index. A single failing manifest
 * is recorded in skipped and does not abort the others (requirements B03).
 */
export async function fetchManifestTexts(
  baseUrl: string,
  entries: RepoIndexEntry[],
  opts: FetchManifestsOptions = {},
): Promise<ManifestFetchResult> {
  const base = normalizeRepoUrl(baseUrl);
  const baseDir = new URL(base + '/');
  const timeoutMs = opts.timeoutMs ?? HTTP_TIMEOUT_MS;
  const concurrency = opts.concurrency ?? MANIFEST_CONCURRENCY;
  const texts = new Map<string, string>();
  const skipped: string[] = [];

  const tasks = entries.map((entry) => async (): Promise<void> => {
    let url: URL;
    try {
      url = resolveManifestUrl(baseDir, entry);
    } catch (err) {
      skipped.push((err as Error).message);
      return;
    }
    let result: FetchTextResult;
    try {
      result = await fetchText(url.toString(), {
        timeoutMs,
        maxBytes: MANIFEST_MAX_BYTES,
        label: 'manifest "' + entry.id + '"',
      });
    } catch (err) {
      skipped.push((err as Error).message);
      return;
    }
    if (result.status !== 200) {
      skipped.push('manifest "' + entry.id + '" at ' + url.toString() + ': HTTP ' + String(result.status));
      return;
    }
    texts.set(entry.id, result.text);
  });

  await runWithConcurrency(tasks, concurrency);
  return { texts, skipped };
}
