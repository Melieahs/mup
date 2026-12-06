/**
 * mup list (requirements 5.5): installed records plus orphaned top-level
 * bundles in install.dir. Read-only: loadConfig/loadState never create files
 * (A25/A26), so an empty environment prints "No packages installed.".
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import { EXIT, MupError } from '../../core/errors.js';
import { installDirOf, loadConfig } from '../../core/config.js';
import { getInstalled, installedIds, loadState } from '../../core/state.js';
import { topLevelApps } from '../../platform/fsx.js';
import type { CommandContext, CommandOutcome } from '../types.js';

interface ListRow {
  id: string;
  version: string;
  status: 'installed' | 'missing' | 'orphaned';
  source: string;
}

export function runList(ctx: CommandContext): CommandOutcome {
  if (ctx.args.options.upgradable === true) {
    // A45: P0 has no upgrade path, so the flag is an explicit unknown option
    // (2) that names the P1 milestone instead of silently ignoring the user.
    throw new MupError(EXIT.USAGE, '未知选项 "--upgradable"（list --upgradable 属于 P1，P0 未实现）', {
      hint: 'run "mup list" for installed packages',
    });
  }
  const root = ctx.root;
  const state = loadState(root);
  const installDir = installDirOf(loadConfig(root).config);

  const rows: ListRow[] = [];
  const managed = new Set<string>();
  for (const id of installedIds(state)) {
    const record = getInstalled(state, id);
    if (record === undefined) continue;
    managed.add(path.resolve(record.path));
    rows.push({
      id,
      version: record.version,
      status: existsSync(record.path) ? 'installed' : 'missing',
      source: record.source,
    });
  }
  for (const appPath of topLevelApps(installDir)) {
    const resolved = path.resolve(appPath);
    if (managed.has(resolved)) continue;
    rows.push({
      id: path.basename(appPath).replace(/\.app$/, ''),
      version: '-',
      status: 'orphaned',
      source: '-',
    });
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));

  const lines: string[] = [];
  const stderrLines: string[] = [];
  if (rows.length === 0) {
    lines.push('No packages installed.');
  } else {
    lines.push('Package'.padEnd(24) + 'Version'.padEnd(14) + 'Status'.padEnd(11) + 'Source');
    for (const row of rows) {
      lines.push(row.id.padEnd(24) + row.version.padEnd(14) + row.status.padEnd(11) + row.source);
      if (row.status === 'missing') stderrLines.push('warning: ' + row.id + ' is recorded but missing at its install path');
    }
  }
  return {
    data: { json: { packages: rows }, lines, stderrLines },
    exitCode: 0,
  };
}
