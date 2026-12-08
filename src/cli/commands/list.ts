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

type RowStatus = 'installed' | 'missing' | 'orphaned' | 'held' | 'pinned';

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
  status: 'upgradable' | 'held' | 'pinned';
  source: string;
}

/** The version on disk (falls back to the record when the bundle is gone). */
function diskVersionOf(recordPath: string, recordVersion: string): string {
  if (!existsSync(recordPath)) return recordVersion;
  return readBundleInfo(recordPath).version ?? recordVersion;
}

/**
 * Render a header + data rows with column widths that grow with the content
 * (a long version such as 158.0.8127.108 must not glue itself to the next
 * column). minWidths keeps the historical column spacing for short values;
 * the last column is never padded so rows carry no trailing spaces.
 */
function formatTable(rows: string[][], minWidths: number[]): string[] {
  const widths = (rows[0] ?? []).map((_, i) => minWidths[i] ?? 0);
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length);
    });
  }
  return rows.map((row) =>
    row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] + 2))).join(''),
  );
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
      status:
        record.hold === true
          ? record.requestedVersion !== undefined
            ? 'pinned'
            : 'held'
          : 'upgradable',
      source: entry.source,
    });
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));

  const lines: string[] = [];
  const stderrLines: string[] = [];
  if (rows.length === 0) {
    lines.push('No packages are upgradable.');
  } else {
    lines.push(
      ...formatTable(
        [
          ['Package', 'Installed', 'Available', 'Status', 'Source'],
          ...rows.map((row) => [row.id, row.installed, row.available, row.status, row.source]),
        ],
        [24, 14, 14, 11, 0],
      ),
    );
    for (const row of rows) {
      if (row.status === 'held') {
        stderrLines.push('note: ' + row.id + ' is held at ' + row.installed + ' (run "mup unhold ' + row.id + '")');
      } else if (row.status === 'pinned') {
        stderrLines.push('note: ' + row.id + ' is pinned at ' + row.installed + ' (run "mup unhold ' + row.id + '")');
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
      status: !present
        ? 'missing'
        : record.hold === true
          ? record.requestedVersion !== undefined
            ? 'pinned'
            : 'held'
          : 'installed',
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
    lines.push(
      ...formatTable(
        [
          ['Package', 'Version', 'Status', 'Source'],
          ...rows.map((row) => [row.id, row.version, row.status, row.source]),
        ],
        [24, 14, 11, 0],
      ),
    );
    for (const row of rows) {
      if (row.status === 'missing') {
        stderrLines.push('warning: ' + row.id + ' is recorded but missing at its install path');
      } else if (row.status === 'held') {
        stderrLines.push('note: ' + row.id + ' is held at ' + row.version + ' (run "mup unhold ' + row.id + '")');
      } else if (row.status === 'pinned') {
        stderrLines.push('note: ' + row.id + ' is pinned at ' + row.version + ' (run "mup unhold ' + row.id + '")');
      }
    }
  }
  return {
    data: { json: { packages: rows }, lines, stderrLines },
    exitCode: 0,
  };
}
