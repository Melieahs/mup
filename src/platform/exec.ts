import { spawnSync } from 'node:child_process';

/**
 * Thin spawnSync wrapper for the macOS tools mup shells out to
 * (hdiutil, ditto, plutil, codesign, spctl, pgrep).
 *
 * Never throws on a non-zero exit: callers decide whether a failure is fatal
 * (unpack/copy) or informational (codesign/spctl).
 */

export const DEFAULT_TIMEOUT_MS = 120_000;

export interface CmdOptions {
  timeoutMs?: number;
  /** Text written to the child's stdin (hdiutil's license prompt needs "Y"). */
  stdin?: string;
}

export interface CmdResult {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  errorMessage?: string;
}

export function runCmd(command: string, args: string[], opts: CmdOptions = {}): CmdResult {
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    ...(opts.stdin === undefined ? {} : { input: opts.stdin }),
  });
  if (res.error) {
    const errno = res.error as NodeJS.ErrnoException;
    return {
      ok: false,
      status: null,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      timedOut: errno.code === 'ETIMEDOUT',
      errorMessage: res.error.message,
    };
  }
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    timedOut: false,
  };
}

/** True when the executable is present on PATH (spawnSync reports ENOENT). */
export function commandAvailable(command: string): boolean {
  const res = runCmd('which', [command], { timeoutMs: 5_000 });
  return res.ok;
}
