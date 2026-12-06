import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { EXIT, MupError } from '../core/errors.js';
import { runCmd } from './exec.js';
import { findApps } from './fsx.js';

export const UNZIP_TIMEOUT_MS = 120_000;

/**
 * Expand a zip with ditto -x -k and return its single .app bundle.
 * ditto (not unzip) preserves resource forks, symlinks and xattrs.
 */
export function unpackZip(archivePath: string, destDir: string): string {
  mkdirSync(destDir, { recursive: true });
  const res = runCmd('ditto', ['-x', '-k', archivePath, destDir], { timeoutMs: UNZIP_TIMEOUT_MS });
  if (!res.ok) {
    throw new MupError(EXIT.VERIFY, 'failed to unpack ' + path.basename(archivePath), {
      reason: (res.stderr || res.stdout || res.errorMessage || 'ditto exited with ' + String(res.status)).trim(),
      hint: 'the archive may be corrupt; re-download it and retry',
    });
  }
  const apps = findApps(destDir, 2);
  if (apps.length === 0) {
    throw new MupError(EXIT.VERIFY, 'no .app bundle found in ' + path.basename(archivePath), {
      reason: 'the zip does not contain a .app bundle',
    });
  }
  if (apps.length > 1) {
    throw new MupError(EXIT.VERIFY, 'multiple .app bundles found in ' + path.basename(archivePath), {
      reason: 'P0 requires exactly one .app in the zip: ' + apps.join(', '),
    });
  }
  return apps[0];
}
