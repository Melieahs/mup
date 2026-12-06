/**
 * Rendering layer: human output goes to stdout/stderr as three-part errors
 * (problem / reason / hint), --json writes exactly one JSON object to stdout
 * and nothing else (A27/A28). Warnings and skipped-item notes are stderr-only
 * and suppressed by --quiet.
 */

import type { CommandData } from '../types.js';
import type { MupError } from '../core/errors.js';

export interface OutputFlags {
  json: boolean;
  quiet: boolean;
  command: string;
}

export function renderSuccess(data: CommandData, flags: OutputFlags): void {
  if (flags.json) {
    const payload = { ok: true, command: flags.command, data: data.json };
    process.stdout.write(JSON.stringify(payload) + '\n');
    return;
  }
  if (!flags.quiet) {
    for (const line of data.lines) process.stdout.write(line + '\n');
  }
  for (const line of data.stderrLines ?? []) {
    process.stderr.write(line + '\n');
  }
}

export function renderFailure(error: MupError, flags: Pick<OutputFlags, 'json' | 'command'>): void {
  if (flags.json) {
    const payload = {
      ok: false,
      command: flags.command,
      error: {
        code: error.code,
        message: error.message,
        ...(error.hint !== undefined ? { hint: error.hint } : {}),
      },
    };
    process.stdout.write(JSON.stringify(payload) + '\n');
    return;
  }
  process.stderr.write('mup: ' + error.message + '\n');
  if (error.reason !== undefined && error.reason !== '') {
    process.stderr.write('  reason: ' + error.reason + '\n');
  }
  if (error.hint !== undefined && error.hint !== '') {
    process.stderr.write('  hint: ' + error.hint + '\n');
  }
}

