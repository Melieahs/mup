import { createReadStream, createWriteStream, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { EXIT, MupError } from '../core/errors.js';
import { copyFile, sha256File } from './fsx.js';

/** Connection timeout, and maximum gap between body chunks: 10 minutes. */
export const DOWNLOAD_TIMEOUT_MS = 600_000;

export interface DownloadProgress {
  /** bytes written to disk so far */
  received: number;
  /** total size from content-length / file size, when known */
  total?: number;
}

export interface AcquireOptions {
  id?: string;
  timeoutMs?: number;
  /** file:// source root is validated by the caller (V6); this only copies. */
  expectedSha256?: string;
  /**
   * Allow a plain http artifact URL. Only set when config.json opts in
   * (security.allowInsecureHttp); the sha256 from the manifest still applies.
   */
  allowHttp?: boolean;
  /**
   * Extra request headers from the manifest artifact (t40). Only honored for
   * https downloads; the file:// copy path ignores them.
   */
  headers?: Record<string, string>;
  /** Called while bytes are written; throttling is the caller's job. */
  onProgress?: (progress: DownloadProgress) => void;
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
    if (opts.onProgress === undefined) {
      copyFile(sourcePath, destPath);
      return destPath;
    }
    // Progress-aware copy: stream the local file so bulk downloads from a
    // file:// source report the same way https does.
    let total: number | undefined;
    try {
      total = statSync(sourcePath).size;
    } catch {
      total = undefined;
    }
    let received = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        opts.onProgress?.({ received, ...(total !== undefined ? { total } : {}) });
        callback(null, chunk);
      },
    });
    try {
      await pipeline(createReadStream(sourcePath), counter, createWriteStream(destPath, { mode: 0o600 }));
    } catch (err) {
      try {
        unlinkSync(destPath);
      } catch {
        /* best effort cleanup of a partial copy */
      }
      throw err;
    }
    return destPath;
  }
  if (parsed.protocol === 'http:') {
    if (opts.allowHttp !== true) {
      throw new MupError(EXIT.UNSUPPORTED, 'refusing insecure http artifact for ' + label, {
        reason: 'plain http artifacts are disabled: ' + url,
        hint: 'use an https URL, or set security.allowInsecureHttp in config.json for a trusted local source',
      });
    }
  } else if (parsed.protocol !== 'https:') {
    throw new MupError(EXIT.UNSUPPORTED, 'unsupported artifact scheme for ' + label + ': ' + parsed.protocol, {
      reason: 'only https://, http:// (opt-in) and file:// artifacts are supported',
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
interface FetchResult {
  response: Response;
  /** aborts the body; the caller owns the idle watchdog */
  controller: AbortController;
}

async function fetchWithHttpsRedirects(
  start: URL,
  timeoutMs: number,
  label: string,
  allowHttp = false,
  headers?: Record<string, string>,
): Promise<FetchResult> {
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      // Manifest headers (t40) are re-sent on every hop so that hosts behind
      // redirects that filter on UA/referer keep working.
      response = await fetch(current, { redirect: 'manual', signal: controller.signal, headers });
    } catch (err) {
      const name = (err as Error).name;
      if (controller.signal.aborted || name === 'TimeoutError' || name === 'AbortError') {
        throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': timeout after ' + String(timeoutMs) + 'ms', {
          reason: 'the server did not respond in time',
          hint: 'check your network connection and retry',
        });
      }
      throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': ' + (err as Error).message, {
        reason: 'network error while fetching ' + current.toString(),
      });
    } finally {
      clearTimeout(timer);
    }
    if (response.status < 300 || response.status >= 400) return { response, controller };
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
    if (next.protocol !== 'https:' && !(allowHttp && next.protocol === 'http:')) {
      throw new MupError(EXIT.UNSUPPORTED, 'refusing insecure redirect for ' + label + ': ' + next.toString(), {
        reason: allowHttp
          ? 'the download was redirected to unsupported scheme ' + next.protocol
          : 'an https download must not be redirected to ' + next.protocol,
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
  const { response, controller } = await fetchWithHttpsRedirects(
    url,
    timeoutMs,
    label,
    opts.allowHttp === true,
    opts.headers,
  );
  if (!response.ok) {
    throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': HTTP ' + String(response.status), {
      reason: 'the server returned ' + String(response.status) + ' ' + response.statusText,
      hint: 'check that the artifact URL still exists in the source',
    });
  }
  if (!response.body) {
    throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': empty response body');
  }
  const lengthHeader = response.headers.get('content-length');
  const total =
    lengthHeader !== null && /^\d+$/.test(lengthHeader) ? Number.parseInt(lengthHeader, 10) : undefined;
  let received = 0;
  // Large artifacts (WeChat is ~500 MB) may take minutes; the transfer is
  // bounded by inactivity, not by total duration, so a slow but steady
  // download is allowed to finish while a stalled socket still fails.
  let idleTimer: NodeJS.Timeout | undefined;
  const armIdle = (): void => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), timeoutMs);
  };
  armIdle();
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      armIdle();
      received += chunk.length;
      opts.onProgress?.({ received, ...(total !== undefined ? { total } : {}) });
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      counter,
      createWriteStream(destPath, { mode: 0o600 }),
    );
  } catch (err) {
    try {
      unlinkSync(destPath);
    } catch {
      /* best effort cleanup of a partial download */
    }
    if (controller.signal.aborted) {
      throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': no data for ' + String(Math.round(timeoutMs / 1000)) + 's', {
        reason: 'the connection stalled before the artifact finished downloading',
        hint: 'check your network connection and retry; the partial download was discarded',
      });
    }
    throw new MupError(EXIT.VERIFY, 'download failed for ' + label + ': ' + (err as Error).message, {
      reason: 'the response was interrupted while writing to disk',
    });
  } finally {
    clearTimeout(idleTimer);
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
