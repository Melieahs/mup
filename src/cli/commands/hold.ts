/**
 * mup hold / mup unhold (cli-spec 2.11): pin an installed package so upgrade
 * skips it. The flag lives in installed.json and every other record field is
 * preserved verbatim; asking for the state a package already has succeeds
 * without touching the file (idempotent).
 */

import { EXIT } from '../../core/errors.js';
import { acquireLock } from '../../core/lock.js';
import { getInstalled, loadState, saveState, setInstalled } from '../../core/state.js';
import type { CommandContext, CommandOutcome } from '../types.js';

interface HoldChange {
  id: string;
  version: string;
}

interface HoldFailure {
  id: string;
  code: number;
  message: string;
}

function runHoldCommand(ctx: CommandContext, hold: boolean): CommandOutcome {
  const root = ctx.root;
  const state = loadState(root);
  const lines: string[] = [];
  const stderrLines: string[] = [];
  const changed: HoldChange[] = [];
  const unchanged: string[] = [];
  const failed: HoldFailure[] = [];
  const targets: HoldChange[] = [];
  const verb = hold ? 'held' : 'unheld';

  for (const id of ctx.args.positionals) {
    const record = getInstalled(state, id);
    if (record === undefined) {
      failed.push({ id, code: EXIT.NOT_FOUND, message: 'package "' + id + '" is not installed' });
      continue;
    }
    if ((record.hold === true) === hold) {
      unchanged.push(id);
      lines.push(id + ' ' + record.version + ' is already ' + verb);
      continue;
    }
    targets.push({ id, version: record.version });
  }

  if (targets.length > 0) {
    if (ctx.dryRun) {
      for (const target of targets) {
        lines.push('Would ' + (hold ? 'hold ' : 'unhold ') + target.id + ' at ' + target.version);
      }
      lines.push('Dry run: nothing was changed.');
    } else {
      const lock = acquireLock(hold ? 'hold' : 'unhold', root);
      try {
        let next = loadState(root);
        for (const target of targets) {
          const record = getInstalled(next, target.id);
          if (record === undefined) {
            failed.push({ id: target.id, code: EXIT.NOT_FOUND, message: 'package "' + target.id + '" is not installed' });
            continue;
          }
          next = setInstalled(next, target.id, { ...record, hold });
          changed.push({ id: target.id, version: target.version });
          lines.push(hold ? target.id + ' ' + target.version + ' held' : target.id + ' unheld');
        }
        saveState(next, root);
      } finally {
        lock.release();
      }
    }
  }

  const changedCount = ctx.dryRun ? 0 : changed.length;
  lines.push(changedCount + ' ' + verb + ', ' + unchanged.length + ' unchanged.');
  for (const item of failed) stderrLines.push('error: ' + item.message);
  const exitCode =
    failed.length === 0 ? EXIT.OK : changedCount > 0 ? EXIT.PARTIAL : failed[0].code;
  return {
    data: {
      json: {
        changed: ctx.dryRun ? [] : changed,
        unchanged,
        failed,
        ...(ctx.dryRun ? { dryRun: true } : {}),
      },
      lines,
      stderrLines,
    },
    exitCode,
  };
}

export function runHold(ctx: CommandContext): CommandOutcome {
  return runHoldCommand(ctx, true);
}

export function runUnhold(ctx: CommandContext): CommandOutcome {
  return runHoldCommand(ctx, false);
}
