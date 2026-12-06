/**
 * Crash-safe file writes (architecture section 5): temp file in the same
 * directory, fsync, rename, then best-effort directory fsync. Every mutable
 * mup document (config.json, installed.json, index.json, repo.json) goes
 * through this helper so a crash never leaves a half-written file behind.
 */

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

/** mkdir -p (recursive, idempotent). */
export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

function tempName(filePath: string): string {
  const token = randomBytes(6).toString('hex');
  return path.join(
    path.dirname(filePath),
    '.' + path.basename(filePath) + '.tmp-' + process.pid + '-' + token,
  );
}

/** Atomically replace filePath with content. Throws on any failure. */
export function atomicWriteFile(filePath: string, content: string | Uint8Array, mode = 0o644): void {
  const tmp = tempName(filePath);
  let fd: number | null = null;
  try {
    fd = openSync(tmp, 'w', mode);
    // writeSync may legally write fewer bytes than requested; loop until the
    // whole buffer is on disk before fsync/rename so a short write cannot
    // produce a truncated JSON document.
    const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    let offset = 0;
    while (offset < data.length) {
      const written = writeSync(fd, data, offset, data.length - offset);
      if (written <= 0) {
        throw new Error('atomic write made no progress (' + String(offset) + '/' + String(data.length) + ' bytes)');
      }
      offset += written;
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* best effort */
      }
    }
    try {
      unlinkSync(tmp);
    } catch {
      /* temp file may not exist */
    }
    throw err;
  }
  // Durability of the rename itself: best effort, not all platforms allow it.
  try {
    const dirFd = openSync(path.dirname(filePath), 'r');
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch {
    /* ignore */
  }
}

/** JSON documents are written with a trailing newline and 2-space indent. */
export function atomicWriteJson(filePath: string, value: unknown): void {
  atomicWriteFile(filePath, JSON.stringify(value, null, 2) + '\n');
}
