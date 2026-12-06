/** mup version: mup / node / data directory; creates nothing (A50 supported). */

import type { CommandContext, CommandOutcome } from '../types.js';
import { MUP_VERSION } from '../env.js';

export function runVersion(ctx: CommandContext): CommandOutcome {
  const dataDir = ctx.root;
  const lines = ['mup ' + MUP_VERSION, 'node ' + process.version, 'root ' + dataDir];
  const json = {
    mupVersion: MUP_VERSION,
    nodeVersion: process.version.replace(/^v/, ''),
    dataDir,
  };
  return { data: { json, lines }, exitCode: 0 };
}
