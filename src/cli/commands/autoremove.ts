/**
 * mup autoremove (cli-spec 2.9): drop backups that no longer match the
 * installed version plus cache files whose package/version is not installed.
 * The index and installed.json are never written; the lock is held while
 * deleting.
 *
 * The plan shown to the user (and the dry-run listing) is built outside the
 * lock, but the plan that actually deletes is rebuilt inside the critical
 * section: state and cache may change between the preview and the confirmation.
 */

import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { EXIT, MupError } from '../../core/errors.js';
import { acquireLock } from '../../core/lock.js';
import { rootPaths } from '../../core/paths.js';
import { loadState } from '../../core/state.js';
import type { InstalledState } from '../../types.js';
import { pathSize, planBackupPrune, type BackupPrunePlan } from '../../platform/backup.js';
import { confirmAction } from '../confirm.js';
import { formatBytes } from '../progress.js';
import type { CommandContext, CommandOutcome } from '../types.js';

const CACHE_EXTENSIONS = ['zip', 'dmg', 'tar', 'pkg', 'iso'];

interface CleanupPlan {
  backupPlan: BackupPrunePlan;
  cacheFiles: string[];
  freedBytes: number;
  summary: string;
}

function buildPlan(root: string, state: InstalledState): CleanupPlan {
  const paths = rootPaths(root);
  const backupPlan = planBackupPrune(root, state.packages);

  // A cached artifact is wanted only while an installed record still points at
  // the same <id>-<version> pair; everything else is an orphan.
  const owned = new Set<string>();
  for (const [id, record] of Object.entries(state.packages)) {
    for (const ext of CACHE_EXTENSIONS) owned.add(id + '-' + record.version + '.' + ext);
  }
  const cacheFiles: string[] = [];
  if (existsSync(paths.cacheDir)) {
    for (const name of readdirSync(paths.cacheDir).sort()) {
      if (!owned.has(name)) cacheFiles.push(path.join(paths.cacheDir, name));
    }
  }

  let freedBytes = backupPlan.bytes;
  for (const file of cacheFiles) freedBytes += pathSize(file);
  const summary = backupPlan.removed.length + ' backup(s) and ' + cacheFiles.length + ' cache file(s)';
  return { backupPlan, cacheFiles, freedBytes, summary };
}

function deletePlan(plan: CleanupPlan, backupsDir: string): void {
  for (const dir of plan.backupPlan.removed) {
    rmSync(dir, { recursive: true, force: true });
    const packageDir = path.dirname(dir);
    // An orphaned package is removed as a whole (removed[] names the package
    // directory itself); for a single version, drop the package directory once
    // it is empty. Never climb above backups/.
    if (packageDir === backupsDir) continue;
    try {
      if (readdirSync(packageDir).length === 0) rmSync(packageDir, { recursive: true, force: true });
    } catch {
      /* the package directory is already gone */
    }
  }
  for (const file of plan.cacheFiles) rmSync(file, { recursive: true, force: true });
}

function emptyResult(lines: string[], stderrLines: string[], dryRun: boolean): CommandOutcome {
  lines.push('Nothing to remove.');
  return {
    data: {
      json: {
        backupsRemoved: [],
        cacheRemoved: [],
        freedBytes: 0,
        ...(dryRun ? { dryRun: true } : {}),
      },
      lines,
      stderrLines,
    },
    exitCode: EXIT.OK,
  };
}

export function runAutoremove(ctx: CommandContext): CommandOutcome {
  const root = ctx.root;
  const lines: string[] = [];
  const stderrLines: string[] = [];

  // Preview: what the user is about to confirm (may be stale by a moment).
  const preview = buildPlan(root, loadState(root));
  if (preview.backupPlan.removed.length === 0 && preview.cacheFiles.length === 0) {
    return emptyResult(lines, stderrLines, ctx.dryRun);
  }

  if (ctx.dryRun) {
    lines.push('Would free ' + formatBytes(preview.freedBytes) + ' from ' + preview.summary + '.');
    for (const dir of preview.backupPlan.removed) lines.push('  backup: ' + dir);
    for (const file of preview.cacheFiles) lines.push('  cache: ' + file);
    lines.push('Dry run: nothing was changed.');
    return {
      data: {
        json: {
          backupsRemoved: preview.backupPlan.removed,
          cacheRemoved: preview.cacheFiles,
          freedBytes: preview.freedBytes,
          dryRun: true,
        },
        lines,
        stderrLines,
      },
      exitCode: EXIT.OK,
    };
  }

  const proceed = confirmAction({
    yes: ctx.yes,
    json: ctx.json,
    question: 'Remove ' + preview.summary + ' and free ' + formatBytes(preview.freedBytes) + '?',
  });
  if (!proceed) {
    throw new MupError(EXIT.CANCELLED, 'Aborted.', { hint: 'pass -y to assume yes' });
  }

  const lock = acquireLock('autoremove', root);
  try {
    // Only this plan deletes: it is built with the lock held.
    const plan = buildPlan(root, loadState(root));
    if (plan.backupPlan.removed.length === 0 && plan.cacheFiles.length === 0) {
      return emptyResult(lines, stderrLines, false);
    }
    deletePlan(plan, rootPaths(root).backupsDir);
    lines.push('Freed ' + formatBytes(plan.freedBytes) + ' from ' + plan.summary + '.');
    return {
      data: {
        json: {
          backupsRemoved: plan.backupPlan.removed,
          cacheRemoved: plan.cacheFiles,
          freedBytes: plan.freedBytes,
        },
        lines,
        stderrLines,
      },
      exitCode: EXIT.OK,
    };
  } finally {
    lock.release();
  }
}
