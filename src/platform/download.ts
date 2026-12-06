import { createWriteStream, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { EXIT, MupError } from '../core/errors.js';
import { copyFile, sha256File } from './fsx.js';

/** Fixed P0 download timeout (architecture R8: not configurable in P0). */
export const DOWNLOAD_TIMEOUT_MS = 60_000;

export interface AcquireOptions {
  id?: string;
  timeoutMs?: number;
  /** file:// source root is validated by the caller (V6); this only copies. */
  expectedSha256?: string;
}

function artifactLabel(url: string, id?: string): string {
  if (id) return id;
  try {
    return new URL(url).pathname.split('/').pop() || url;
  } catch {
    return url;
  }
}

/**
 * Put an artifact at dest: file:// is copied, https:// is streamed to disk.
 * http is rejected with 7 (A9); any download failure is a VERIFY (4) error.
 * Streams to disk instead of buffering the whole artifact (R8).
 */
export async function acquireArtifact(url: string, destPath: string, opts: AcquireOptions = {}): Promise<string> {
  const label = artifactLabel(url, opts.id);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new MupError(EXIT.VERIFY, 'invalid artifact URL for ' + label + ': ' + url, {
      reason: 'the manifest URL is not an absolute URL',
    });
  }
  if (parsed.protocol === 'file:') {
    // A file URL may name a host (file://host/path); only local files are
    // allowed here, and malformed percent-escapes must be a clean VERIFY
    // error rather than an uncaught URIError.
    if (parsed.hostname !== '' && parsed.hostname !== 'localhost') {
      throw new MupError(EXIT.VERIFY, 'invalid file URL for ' + label + ': remote host "' + parsed.hostname + '" is not allowed', {
        reason: 'file artifacts must point at a path on this machine',
      });
    }
    let sourcePath: string;
    try {
      sourcePath = decodeURIComponent(parsed.pathname);
    } catch (err) {
      throw new MupError(EXIT.VERIFY, 'invalid file URL for ' + label + ': ' + (err as Error).message, {
        reason: 'the artifact URL contains a malformed percent escape: ' + url,
      });
    }
    copyFile(sourcePath, destPath);
    return destPath;
  }
  if (parsed.protocol === 'http:') {
    throw new MupError(EXIT.UNSUPPORTED, 'refusing insecure http artifact for ' + label, {
      reason: 'P0 only accepts https:// (and file:// for local sources): ' + url,
      hint: 'ask the source maintainer for an https URL',
    });
  }
  if (parsed.protocol !== 'https:') {
    throw new MupError(EXIT.UNSUPPORTED, 'unsupported artifact scheme for ' + label + ': ' + parsed.protocol, {
      reason: 'only https:// and file:// artifacts are supported in P0',
    });
  }
  await downloadHttps(parsed, destPath, opts);
  return destPath;
}

/** Maximum redirect hops followed for one artifact download. */
export const MAX_REDIRECTS = 5;

/**
 * Fetch an https URL and follow redirects one hop at a time with
 * redirect:'manual' so every Location can be checked before it is followed:
 * an https URL must never be downgraded to http (fetch 'follow' would do that
 * silently). Redirect chains are capped at MAX_REDIRECTS.
 */
async function fetchWithHttpsRedirects(start: URL, timeoutMs: number, label: string): Promise<Response> {
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      const name = (err as Error).name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': timeout after ' + String(timeoutMs) + 'ms', {
          reason: 'the server did not respond in time',
        });
      }
      throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': ' + (err as Error).message, {
        reason: 'network error while fetching ' + current.toString(),
      });
    }
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get('location');
    try {
      await response.body?.cancel();
    } catch {
      /* the socket is released with the response */
    }
    if (location === null || location === '') {
      throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': HTTP ' + String(response.status) + ' redirect without Location');
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': invalid redirect target ' + location);
    }
    if (next.protocol !== 'https:') {
      throw new MupError(EXIT.UNSUPPORTED, 'refusing insecure redirect for ' + label + ': ' + next.toString(), {
        reason: 'an https download must not be redirected to ' + next.protocol,
        hint: 'ask the source maintainer to serve the artifact over https directly',
      });
    }
    if (hop === MAX_REDIRECTS) {
      throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': too many redirects (max ' + String(MAX_REDIRECTS) + ')');
    }
    current = next;
  }
  throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': too many redirects (max ' + String(MAX_REDIRECTS) + ')');
}

async function downloadHttps(url: URL, destPath: string, opts: AcquireOptions): Promise<void> {
  const label = artifactLabel(url.toString(), opts.id);
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const response = await fetchWithHttpsRedirects(url, timeoutMs, label);
  if (!response.ok) {
    throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': HTTP ' + String(response.status), {
      reason: 'the server returned ' + String(response.status) + ' ' + response.statusText,
      hint: 'check that the artifact URL still exists in the source',
    });
  }
  if (!response.body) {
    throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': empty response body');
  }
  try {
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(destPath, { mode: 0o600 }));
  } catch (err) {
    try {
      unlinkSync(destPath);
    } catch {
      /* best effort cleanup of a partial download */
    }
    throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': ' + (err as Error).message, {
      reason: 'the response was interrupted while writing to disk',
    });
  }
  const size = statSync(destPath).size;
  if (size === 0) {
    throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': empty file');
  }
}

/**
 * Verify a staged artifact against the manifest sha256.
 * On mismatch the file is deliberately KEPT (hint names it) so the user can
 * inspect it; the install orchestration removes it only after reporting.
 */
export async function verifySha256(filePath: string, expected: string | undefined, opts: { id?: string } = {}): Promise<string> {
  const actual = await sha256File(filePath);
  if (expected === undefined || expected === '') return actual;
  if (actual !== expected.toLowerCase()) {
    const label = opts.id ?? path.basename(filePath);
    throw new MupError(EXIT.VERIFY, 'SHA-256 mismatch for ' + label, {
      reason: 'expected ' + expected + ', got ' + actual,
      hint: 'the downloaded artifact is kept at ' + filePath + ' for inspection; re-download after the source is fixed',
    });
  }
  return actual;
}
