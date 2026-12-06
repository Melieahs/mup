import path from 'node:path';
import { EXIT, MupError } from '../core/errors.js';
import { runCmd } from './exec.js';

/**
 * Darwin check. MUP_FORCE_PLATFORM is a test hook (NF1/B17): a non-empty value
 * overrides the real platform so the non-macOS path is reachable on a Mac.
 */
export function detectPlatform(): 'darwin' | 'other' {
  const forced = process.env.MUP_FORCE_PLATFORM;
  if (forced !== undefined && forced !== '') {
    return forced === 'darwin' ? 'darwin' : 'other';
  }
  return process.platform === 'darwin' ? 'darwin' : 'other';
}

export function requireDarwin(): void {
  if (detectPlatform() !== 'darwin') {
    throw new MupError(EXIT.RUNTIME, 'macOS only', {
      reason: 'this build confirms it is running on darwin before touching the filesystem',
    });
  }
}

/** Escape ERE metacharacters so a literal path matches itself in pgrep -f. */
export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Running-bundle detection: pgrep -f <bundle>/Contents/MacOS/ (Q7: never
 * terminate the app, only refuse to remove a running one). The needle is a
 * regular expression to pgrep, so it is escaped first: a path containing
 * "(", "[" or "+" must not match unrelated processes.
 */
export function appIsRunning(appPath: string): { running: boolean; pid?: number } {
  const needle = escapeRegExp(path.join(appPath, 'Contents', 'MacOS') + path.sep);
  const res = runCmd('pgrep', ['-f', needle], { timeoutMs: 10_000 });
  if (!res.ok) return { running: false };
  const pid = Number.parseInt(res.stdout.trim().split(/\s+/)[0] ?? '', 10);
  if (!Number.isInteger(pid) || pid <= 0) return { running: false };
  return { running: true, pid };
}
