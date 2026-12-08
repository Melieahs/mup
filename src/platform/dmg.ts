import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { EXIT, MupError } from '../core/errors.js';
import { runCmd } from './exec.js';
import { copyApp, findApps } from './fsx.js';

export const MOUNT_TIMEOUT_MS = 120_000;

export type MountableImageFormat = 'dmg' | 'iso';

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
  return mountAndStage(archivePath, workDir, 'dmg');
}

/**
 * Same staging as a dmg for ISO 9660 / UDF optical images (common on macOS
 * app mirrors). hdiutil mounts .iso natively; a plain CD image that lacks the
 * disk-image metadata gets one retry with the raw CD class hint.
 */
export function unpackIso(archivePath: string, workDir: string): DmgUnpackResult {
  return mountAndStage(archivePath, workDir, 'iso');
}

function mountAndStage(archivePath: string, workDir: string, format: MountableImageFormat): DmgUnpackResult {
  const name = path.basename(archivePath);
  const mountPoint = path.join(workDir, 'mnt');
  mkdirSync(mountPoint, { recursive: true });
  const warnings: string[] = [];
  const attach = attachImage(archivePath, mountPoint, format);
  if (!attach.ok) {
    rmSync(mountPoint, { recursive: true, force: true });
    throw new MupError(EXIT.VERIFY, 'failed to mount ' + name, {
      reason: (attach.stderr || attach.stdout || attach.errorMessage || 'hdiutil attach failed').trim(),
      hint: format === 'iso'
        ? 'the ISO may be corrupt or not a mountable CD/DVD image; re-download it and retry'
        : 'the dmg may be corrupt; re-download it and retry',
    });
  }
  try {
    const apps = findApps(mountPoint, 2);
    if (apps.length === 0) {
      throw new MupError(EXIT.VERIFY, 'no .app bundle found in ' + name, {
        reason: 'the ' + format + ' does not contain a top-level .app',
        hint: format === 'iso'
          ? 'if the ISO only ships a .pkg installer, extracting an .app from it is not supported yet'
          : undefined,
      });
    }
    if (apps.length > 1) {
      throw new MupError(EXIT.VERIFY, 'multiple .app bundles found in ' + name, {
        reason: 'P0 requires exactly one .app in the ' + format + ': ' + apps.join(', '),
      });
    }
    const staged = path.join(workDir, path.basename(apps[0]));
    copyApp(apps[0], staged);
    return { appPath: staged, warnings };
  } finally {
    detach(mountPoint, warnings);
  }
}

function attachImage(archivePath: string, mountPoint: string, format: MountableImageFormat) {
  // Some dmgs ship a license agreement (deskflow, for example); hdiutil then
  // waits for confirmation on stdin. "Y" accepts it; images without an SLA
  // never read stdin, so the input is harmless there.
  const opts = { timeoutMs: MOUNT_TIMEOUT_MS, stdin: 'Y\n' };
  const direct = ['attach', '-nobrowse', '-readonly', '-mountpoint', mountPoint, archivePath];
  const first = runCmd('hdiutil', direct, opts);
  if (first.ok || format !== 'iso') return first;
  // Bare ISO 9660 images without UDIF/UDF metadata are occasionally rejected
  // until the raw CD class is forced (e.g. some resource-site rips).
  return runCmd('hdiutil', ['attach', '-nobrowse', '-readonly', '-imagekey', 'diskimage-class=CRawDiskImage', '-mountpoint', mountPoint, archivePath], opts);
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
