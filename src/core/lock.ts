/**
 * Cross-process state lock ($MUP_ROOT/locks/state.lock), architecture section 5.
 *
 * O_CREAT | O_EXCL acquisition, JSON payload with the owning pid. A second
 * process that finds a live owner exits with code 6; a stale lock (dead pid or
 * unparsable payload) is removed once and acquisition is retried exactly once.
 * The lock is released in a finally block by the caller and on process exit as
 * a best-effort fallback.
 */

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import type { LockInfo } from '../types.js';
import { EXIT, MupError } from './errors.js';
import { resolveRoot, rootPaths } from './paths.js';

export interface LockHandle {
  readonly path: string;
  readonly info: LockInfo;
  release(): void;
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    // EPERM means the pid exists but belongs to another user: treat as alive.
    return true;
  }
}

function readLockInfo(filePath: string): LockInfo | null {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<LockInfo>;
    if (typeof parsed.pid !== 'number') return null;
    return {
      pid: parsed.pid,
      command: typeof parsed.command === 'string' ? parsed.command : 'unknown',
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : new Date(0).toISOString(),
    };
  } catch {
    return null;
  }
}

function lockedError(owner: LockInfo | null): MupError {
  const pidPart = owner ? ' (pid ' + owner.pid + ')' : '';
  return new MupError(EXIT.LOCKED, 'another mup instance is running' + pidPart, {
    reason: owner ? 'hold by "' + owner.command + '" since ' + owner.startedAt : 'the lock file could not be inspected',
    hint: 'wait for the other mup command to finish, then retry',
  });
}

function createLock(filePath: string, command: string): LockHandle {
  const info: LockInfo = { pid: process.pid, command, startedAt: new Date().toISOString() };
  const fd = openSync(filePath, 'wx', 0o644);
  try {
    writeSync(fd, JSON.stringify(info, null, 2) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    process.removeListener('exit', onExit);
    try {
      unlinkSync(filePath);
    } catch {
      /* already gone */
    }
  };
  const onExit = (): void => {
    if (released) return;
    try {
      unlinkSync(filePath);
    } catch {
      /* best effort during shutdown */
    }
  };
  process.once('exit', onExit);
  return { path: filePath, info, release };
}

/**
 * Acquire the state lock for a mutating command. Throws MupError(LOCKED, 6)
 * when another live process owns it.
 */
export function acquireLock(command: string, root: string = resolveRoot()): LockHandle {
  const paths = rootPaths(root);
  mkdirSync(paths.locksDir, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return createLock(paths.lockFile, command);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const owner = readLockInfo(paths.lockFile);
      if (owner && isAlive(owner.pid)) throw lockedError(owner);
      // Stale lock: remove it and retry exactly once.
      try {
        unlinkSync(paths.lockFile);
      } catch {
        /* race with another cleaner: the retry reports the real state */
      }
    }
  }
  throw lockedError(readLockInfo(paths.lockFile));
}

/** Path of the state lock for diagnostics/tests. */
export function lockFilePath(root: string = resolveRoot()): string {
  return path.join(rootPaths(root).locksDir, 'state.lock');
}
