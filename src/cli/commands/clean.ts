/**
 * mup clean (cli-spec 2.10): delete downloaded artifacts from
 * $MUP_ROOT/cache. The directory itself stays (only its entries are removed),
 * the index and installed.json are never touched, and the cache is scanned and
 * emptied inside the lock so a concurrent install cannot lose a file it is
 * using (t25/t28: the delete plan must come from a locked scan).
 */

import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { EXIT, MupError } from '../../core/errors.js';
import { acquireLock } from '../../core/lock.js';
import { rootPaths } from '../../core/paths.js';
import { pathSize } from '../../platform/backup.js';
import { confirmAction } from '../confirm.js';
import { formatBytes } from '../progress.js';
import type { CommandContext, CommandOutcome } from '../types.js';

interface CacheScan {
  entries: string[];
  freedBytes: number;
}

function scanCache(cacheDir: string): CacheScan {
  if (!existsSync(cacheDir)) return { entries: [], freedBytes: 0 };
  const entries = readdirSync(cacheDir).sort();
  let freedBytes = 0;
  for (const name of entries) freedBytes += pathSize(path.join(cacheDir, name));
  return { entries, freedBytes };
}

export function runClean(ctx: CommandContext): CommandOutcome {
  const cacheDir = rootPaths(ctx.root).cacheDir;
  const lines: string[] = [];
  const stderrLines: string[] = [];

  if (ctx.dryRun) {
    // A dry run only reports and deletes nothing, so it takes no lock: the
    // scan can race with a concurrent install, but no state is changed here.
    const preview = scanCache(cacheDir);
    if (preview.entries.length === 0) {
      lines.push('Nothing to clean.');
      return {
        data: { json: { freedBytes: 0, files: 0, dryRun: true }, lines, stderrLines },
        exitCode: EXIT.OK,
      };
    }
    lines.push('Would free ' + formatBytes(preview.freedBytes) + ' (' + preview.entries.length + ' file(s)).');
    lines.push('Dry run: nothing was changed.');
    return {
      data: { json: { freedBytes: preview.freedBytes, files: preview.entries.length, dryRun: true }, lines, stderrLines },
      exitCode: EXIT.OK,
    };
  }

  const preview = scanCache(cacheDir);
  if (preview.entries.length === 0) {
    lines.push('Nothing to clean.');
    return {
      data: { json: { freedBytes: 0, files: 0 }, lines, stderrLines },
      exitCode: EXIT.OK,
    };
  }
  const proceed = confirmAction({
    yes: ctx.yes,
    json: ctx.json,
    question: 'Remove ' + preview.entries.length + ' cache file(s) and free ' + formatBytes(preview.freedBytes) + '?',
  });
  if (!proceed) {
    throw new MupError(EXIT.CANCELLED, 'Aborted.', { hint: 'pass -y to assume yes' });
  }

  const lock = acquireLock('clean', ctx.root);
  try {
    // Recompute under the lock: the confirmation above is only a preview and
    // the delete must follow a scan no other mup process could have raced.
    const plan = scanCache(cacheDir);
    if (plan.entries.length === 0) {
      lines.push('Nothing to clean.');
      return {
        data: { json: { freedBytes: 0, files: 0 }, lines, stderrLines },
        exitCode: EXIT.OK,
      };
    }
    lines.push('Freed ' + formatBytes(plan.freedBytes) + ' (' + plan.entries.length + ' file(s)).');
    for (const name of plan.entries) rmSync(path.join(cacheDir, name), { recursive: true, force: true });
    return {
      data: { json: { freedBytes: plan.freedBytes, files: plan.entries.length }, lines, stderrLines },
      exitCode: EXIT.OK,
    };
  } finally {
    lock.release();
  }
}
