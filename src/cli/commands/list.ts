/**
 * mup list (requirements 5.5, P1): installed records plus orphaned top-level
 * bundles in install.dir. --upgradable keeps only packages whose index version
 * is newer than the bundle on disk (cli-spec 2.2); held packages show "held".
 * Read-only: loadConfig/loadState/readGlobalIndex never create files (A25/A26).
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import { installDirOf, loadConfig } from '../../core/config.js';
import { getInstalled, installedIds, loadState } from '../../core/state.js';
import { compareVersions } from '../../core/version.js';
import { readBundleInfo } from '../../platform/bundle.js';
import { topLevelApps } from '../../platform/fsx.js';
import { readGlobalIndex } from '../../repo/global-index.js';
import type { CommandContext, CommandOutcome } from '../types.js';

type RowStatus = 'installed' | 'missing' | 'orphaned' | 'held';

interface ListRow {
  id: string;
  version: string;
  status: RowStatus;
  source: string;
}

interface UpgradableRow {
  id: string;
  installed: string;
  available: string;
  status: 'upgradable' | 'held';
  source: string;
}

/** The version on disk (falls back to the record when the bundle is gone). */
function diskVersionOf(recordPath: string, recordVersion: string): string {
  if (!existsSync(recordPath)) return recordVersion;
  return readBundleInfo(recordPath).version ?? recordVersion;
}

function runListUpgradable(ctx: CommandContext): CommandOutcome {
  const root = ctx.root;
  const state = loadState(root);
  const index = readGlobalIndex(root);
  const rows: UpgradableRow[] = [];
  for (const id of installedIds(state)) {
    const record = getInstalled(state, id);
    if (record === undefined) continue;
    const entry = index?.packages[id];
    if (entry === undefined) continue;
    const installed = diskVersionOf(record.path, record.version);
    if (compareVersions(entry.version, installed) <= 0) continue;
    rows.push({
      id,
      installed,
      available: entry.version,
      status: record.hold === true ? 'held' : 'upgradable',
      source: entry.source,
    });
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));

  const lines: string[] = [];
  const stderrLines: string[] = [];
  if (rows.length === 0) {
    lines.push('No packages are upgradable.');
  } else {
    lines.push('Package'.padEnd(24) + 'Installed'.padEnd(14) + 'Available'.padEnd(14) + 'Status'.padEnd(11) + 'Source');
    for (const row of rows) {
      lines.push(
        row.id.padEnd(24) + row.installed.padEnd(14) + row.available.padEnd(14) + row.status.padEnd(11) + row.source,
      );
      if (row.status === 'held') {
        stderrLines.push('note: ' + row.id + ' is held at ' + row.installed + ' (run "mup unhold ' + row.id + '")');
      }
    }
  }
  return { data: { json: { packages: rows }, lines, stderrLines }, exitCode: 0 };
}

export function runList(ctx: CommandContext): CommandOutcome {
  if (ctx.args.options.upgradable === true) return runListUpgradable(ctx);

  const root = ctx.root;
  const state = loadState(root);
  const installDir = installDirOf(loadConfig(root).config);

  const rows: ListRow[] = [];
  const managed = new Set<string>();
  for (const id of installedIds(state)) {
    const record = getInstalled(state, id);
    if (record === undefined) continue;
    managed.add(path.resolve(record.path));
    const present = existsSync(record.path);
    rows.push({
      id,
      version: record.version,
      status: !present ? 'missing' : record.hold === true ? 'held' : 'installed',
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
      if (row.status === 'missing') {
        stderrLines.push('warning: ' + row.id + ' is recorded but missing at its install path');
      } else if (row.status === 'held') {
        stderrLines.push('note: ' + row.id + ' is held at ' + row.version + ' (run "mup unhold ' + row.id + '")');
      }
    }
  }
  return {
    data: { json: { packages: rows }, lines, stderrLines },
    exitCode: 0,
  };
}
