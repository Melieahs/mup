/**
 * Host facts shared by install/update/version. Kept in one place so tests can
 * reason about the same values the engine sees.
 */

import type { Arch } from '../types.js';
import { runCmd } from '../platform/exec.js';

export const MUP_VERSION = '0.11.0';

export function hostArch(): Arch {
  return process.arch === 'arm64' ? 'arm64' : 'x86_64';
}

/**
 * macOS product version (e.g. 14.5), or undefined when it cannot be
 * determined. Never fall back to os.release(): that is the Darwin/kernel
 * version, and comparing os.min against it would accept packages the host
 * cannot run (V12 is skipped instead; unsupported is safer than wrong).
 */
export function hostOsVersion(): string | undefined {
  const result = runCmd('sw_vers', ['-productVersion'], { timeoutMs: 5000 });
  if (!result.ok) return undefined;
  const value = result.stdout.trim();
  if (value === '') return undefined;
  if (!/^\d+(\.\d+)*$/.test(value)) return undefined;
  return value;
}
