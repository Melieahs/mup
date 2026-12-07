/**
 * mup remove (requirements 5.8): delete only the recorded bundle (uninstall
 * paths are ignored in P0), never user data. Confirmation precedes the lock;
 * -y skips it, EOF aborts with 5 (A47) before anything is deleted.
 */

import { EXIT, MupError, isMupError } from '../../core/errors.js';
import { acquireLock } from '../../core/lock.js';
import { getInstalled, loadState } from '../../core/state.js';
import { removePackage } from '../../platform/install.js';
import { confirmAction } from '../confirm.js';
import type { CommandContext, CommandOutcome } from '../types.js';

interface RemovedInfo {
  id: string;
  version: string;
  path: string;
}

interface FailedPackage {
  id: string;
  code: number;
  message: string;
}

function exitCodeFor(removed: RemovedInfo[], failed: FailedPackage[]): number {
  if (failed.length === 0) return EXIT.OK;
  if (removed.length > 0) return EXIT.PARTIAL;
  return failed[0].code;
}

export function runRemove(ctx: CommandContext): CommandOutcome {
  const root = ctx.root;
  const state = loadState(root);
  const targets: Array<{ id: string; version: string; path: string }> = [];
  const failed: FailedPackage[] = [];
  for (const id of ctx.args.positionals) {
    const record = getInstalled(state, id);
    if (record === undefined) {
      failed.push({ id, code: EXIT.NOT_FOUND, message: 'package "' + id + '" is not installed' });
      continue;
    }
    targets.push({
      id,
      version: record.version,
      path: record.path,
    });
  }

  const lines: string[] = [];
  const stderrLines: string[] = [];
  const removed: RemovedInfo[] = [];

  if (ctx.dryRun) {
    for (const target of targets) {
      try {
        const outcome = removePackage({ id: target.id, root, dryRun: true });
        removed.push({ id: outcome.id, version: outcome.version, path: outcome.path });
        lines.push('Would remove ' + target.id + ' (' + target.version + ') from ' + target.path);
        for (const warning of outcome.warnings) stderrLines.push('warning: ' + warning);
      } catch (err) {
        if (isMupError(err)) failed.push({ id: target.id, code: err.code, message: err.message });
        else failed.push({ id: target.id, code: EXIT.RUNTIME, message: (err as Error).message });
      }
    }
    lines.push('Dry run: nothing was changed.');
    for (const item of failed) stderrLines.push('error: ' + item.message);
    return {
      data: { json: { removed, failed, dryRun: true }, lines, stderrLines },
      exitCode: exitCodeFor(removed, failed),
    };
  }

  if (targets.length === 0) {
    for (const item of failed) stderrLines.push('error: ' + item.message);
    return { data: { json: { removed, failed }, lines, stderrLines }, exitCode: exitCodeFor(removed, failed) };
  }

  const proceed = confirmAction({
    yes: ctx.yes,
    json: ctx.json,
    question: 'The following packages will be removed: ' + targets.map((t) => t.id + ' (' + t.version + ')').join(', '),
  });
  if (!proceed) {
    throw new MupError(EXIT.CANCELLED, 'Aborted.', { hint: 'pass -y to assume yes' });
  }

  const lock = acquireLock('remove', root);
  try {
    for (const target of targets) {
      try {
        const outcome = removePackage({ id: target.id, root });
        removed.push({ id: outcome.id, version: outcome.version, path: outcome.path });
        lines.push('Removing ' + target.id + ' (' + target.version + ')...');
        for (const warning of outcome.warnings) stderrLines.push('warning: ' + warning);
      } catch (err) {
        if (isMupError(err)) failed.push({ id: target.id, code: err.code, message: err.message });
        else failed.push({ id: target.id, code: EXIT.RUNTIME, message: (err as Error).message });
      }
    }
  } finally {
    lock.release();
  }

  lines.push(removed.length + ' removed, 0 upgraded, 0 installed.');
  for (const item of failed) stderrLines.push('error: ' + item.message);
  return { data: { json: { removed, failed }, lines, stderrLines }, exitCode: exitCodeFor(removed, failed) };
}
