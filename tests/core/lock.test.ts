import { describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock, lockFilePath } from '../../src/core/lock.js';
import { MupError } from '../../src/core/errors.js';
import { rootPaths } from '../../src/core/paths.js';

const helpersDir = fileURLToPath(new URL('../helper/', import.meta.url));
const holdHelper = path.join(helpersDir, 'hold-lock.mjs');
const tryHelper = path.join(helpersDir, 'try-lock.mjs');

function tempRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'mup-lock-'));
}

function startHolder(root: string): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [holdHelper, root], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('holder did not become ready in time'));
    }, 15000);
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      if (buffer.includes('ready')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      if (!buffer.includes('ready')) {
        clearTimeout(timer);
        reject(new Error('holder exited early with code ' + String(code)));
      }
    });
  });
}

function runTryLock(root: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tryHelper, root], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once('exit', () => resolve()));
}

describe('acquireLock', () => {
  it('writes a LockInfo payload and releases it', () => {
    const root = tempRoot();
    const handle = acquireLock('install', root);
    try {
      const file = lockFilePath(root);
      expect(existsSync(file)).toBe(true);
      const info = JSON.parse(readFileSync(file, 'utf8'));
      expect(info.pid).toBe(process.pid);
      expect(info.command).toBe('install');
      expect(Number.isNaN(Date.parse(info.startedAt))).toBe(false);
      expect(handle.path).toBe(file);
    } finally {
      handle.release();
    }
    expect(existsSync(lockFilePath(root))).toBe(false);
    const again = acquireLock('remove', root);
    again.release();
  });

  it('rejects a second acquisition with exit code 6', () => {
    const root = tempRoot();
    const handle = acquireLock('install', root);
    try {
      try {
        acquireLock('remove', root);
        throw new Error('expected the second acquisition to fail');
      } catch (err) {
        expect(err).toBeInstanceOf(MupError);
        expect((err as MupError).code).toBe(6);
        expect((err as MupError).message).toContain('another mup instance is running');
      }
    } finally {
      handle.release();
    }
  });

  it('removes a stale lock whose pid is gone', () => {
    const root = tempRoot();
    const paths = rootPaths(root);
    mkdirSync(paths.locksDir, { recursive: true });
    writeFileSync(
      paths.lockFile,
      JSON.stringify({ pid: 999999, command: 'install', startedAt: new Date().toISOString() }),
      'utf8',
    );
    const handle = acquireLock('install', root);
    expect(handle.info.pid).toBe(process.pid);
    handle.release();
  });

  it('replaces a lock file with an unreadable payload', () => {
    const root = tempRoot();
    const paths = rootPaths(root);
    mkdirSync(paths.locksDir, { recursive: true });
    writeFileSync(paths.lockFile, 'not json', 'utf8');
    const handle = acquireLock('install', root);
    handle.release();
    expect(existsSync(paths.lockFile)).toBe(false);
  });
});

describe('cross-process locking', () => {
  it('a second process exits with code 6 while the first holds the lock', async () => {
    const root = tempRoot();
    const holder = await startHolder(root);
    try {
      const result = await runTryLock(root);
      expect(result.code).toBe(6);
      expect(result.stderr).toContain('another mup instance is running');
    } finally {
      holder.kill('SIGTERM');
      await waitForExit(holder);
    }
    expect(existsSync(lockFilePath(root))).toBe(false);
  }, 30000);

  it('recovers a lock left behind by a killed process', async () => {
    const root = tempRoot();
    const holder = await startHolder(root);
    holder.kill('SIGKILL');
    await waitForExit(holder);
    expect(existsSync(lockFilePath(root))).toBe(true);
    const result = await runTryLock(root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('acquired');
  }, 30000);
});
