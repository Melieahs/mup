import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { EXIT, MupError } from '../core/errors.js';
import { runCmd } from './exec.js';
import { copyApp, findApps } from './fsx.js';

export const MOUNT_TIMEOUT_MS = 120_000;

export interface DmgUnpackResult {
  /** absolute path of the .app copied into the work directory */
  appPath: string;
  warnings: string[];
}

/**
 * Mount a dmg read-only, copy its single top-level .app into workDir, and
 * always detach (also when the copy or lookup fails). detach is retried once
 * with -force (architecture R1); a stuck mount is a VERIFY error.
 */
export function unpackDmg(archivePath: string, workDir: string): DmgUnpackResult {
  const mountPoint = path.join(workDir, 'mnt');
  mkdirSync(mountPoint, { recursive: true });
  const warnings: string[] = [];
  // Some dmgs ship a license agreement (deskflow, for example); hdiutil then
  // waits for confirmation on stdin. "Y" accepts it; dmgs without an SLA never
  // read stdin, so the input is harmless there.
  const attach = runCmd('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mountPoint, archivePath], {
    timeoutMs: MOUNT_TIMEOUT_MS,
    stdin: 'Y\n',
  });
  if (!attach.ok) {
    rmSync(mountPoint, { recursive: true, force: true });
    throw new MupError(EXIT.VERIFY, 'failed to mount ' + path.basename(archivePath), {
      reason: (attach.stderr || attach.stdout || attach.errorMessage || 'hdiutil attach failed').trim(),
      hint: 'the dmg may be corrupt; re-download it and retry',
    });
  }
  try {
    const apps = findApps(mountPoint, 2);
    if (apps.length === 0) {
      throw new MupError(EXIT.VERIFY, 'no .app bundle found in ' + path.basename(archivePath), {
        reason: 'the dmg does not contain a top-level .app',
      });
    }
    if (apps.length > 1) {
      throw new MupError(EXIT.VERIFY, 'multiple .app bundles found in ' + path.basename(archivePath), {
        reason: 'P0 requires exactly one .app in the dmg: ' + apps.join(', '),
      });
    }
    const staged = path.join(workDir, path.basename(apps[0]));
    copyApp(apps[0], staged);
    return { appPath: staged, warnings };
  } finally {
    detach(mountPoint, warnings);
  }
}

/**
 * Best-effort detach: -force is already the last resort, so a stuck mount is
 * reported as a warning instead of throwing. Throwing here would replace the
 * real install failure (e.g. "no .app in dmg") with a detach error and hide
 * the cause. The mount point is cleaned up on a best-effort basis afterwards.
 */
function detach(mountPoint: string, warnings: string[]): void {
  const first = runCmd('hdiutil', ['detach', mountPoint], { timeoutMs: 60_000 });
  if (!first.ok) {
    const forced = runCmd('hdiutil', ['detach', '-force', mountPoint], { timeoutMs: 60_000 });
    if (forced.ok) {
      warnings.push('detach of ' + mountPoint + ' needed -force');
    } else {
      warnings.push(
        'failed to detach ' + mountPoint + ': ' +
          (forced.stderr || first.stderr || 'hdiutil detach failed').trim() +
          ' (run "hdiutil detach -force ' + mountPoint + '" manually)',
      );
    }
  }
  try {
    rmSync(mountPoint, { recursive: true, force: true });
  } catch {
    /* still mounted or already removed: nothing else to clean up here */
  }
}
