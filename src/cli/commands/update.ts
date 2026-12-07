/**
 * mup update (requirements 5.3): sync every enabled native source into
 * $MUP_ROOT/repos/<name>, then rebuild the merged index. A source that fails
 * keeps its previous copy and is reported once; manifests that fail V1-V9 are
 * skipped (exit 10) and never copied. A broken source never leaves a partial
 * merged index (B01).
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { RepoConfig, RepoIndex } from '../../types.js';
import { EXIT, MupError } from '../../core/errors.js';
import { loadConfig } from '../../core/config.js';
import { homeDir, rootPaths } from '../../core/paths.js';
import { ensureDir } from '../../core/atomic.js';
import { acquireLock } from '../../core/lock.js';
import { readSourceIndex } from '../../repo/source-index.js';
import { mergeIndexes, writeGlobalIndex, type SourceCandidate } from '../../repo/global-index.js';
import { syncRepo } from '../../repo/sync.js';
import { hostArch, hostOsVersion } from '../env.js';
import type { CommandContext, CommandOutcome } from '../types.js';

interface RepoReport {
  name: string;
  state: string;
  packages: number;
  error?: string;
}

export async function runUpdate(ctx: CommandContext): Promise<CommandOutcome> {
  const root = ctx.root;
  const { config } = loadConfig(root);
  const requested = ctx.args.positionals;
  const enabled = config.repos.filter((repo) => repo.enabled !== false);

  if (requested.length === 0 && enabled.length === 0) {
    // B18/F8: even a no-op update proves $MUP_ROOT is usable; an unwritable
    // root becomes a friendly permission error (5) instead of a silent 0.
    ensureDir(rootPaths(root).locksDir);
    // A50/F10: an empty configuration still leaves a valid merged index behind
    // ({"schemaVersion":1,"packages":{}}), so a fresh $MUP_ROOT behaves like
    // one that has already been updated (and no $HOME/.mup is touched).
    const emptyLock = acquireLock('update', root);
    try {
      writeGlobalIndex(root, {});
    } finally {
      emptyLock.release();
    }
    return {
      data: { json: { repos: [], skipped: [], total: 0 }, lines: ['No repositories configured.'] },
      exitCode: 0,
    };
  }

  const targets: RepoConfig[] = [];
  if (requested.length > 0) {
    for (const name of requested) {
      const found = config.repos.find((repo) => repo.name === name);
      if (found === undefined) {
        throw new MupError(EXIT.NOT_FOUND, 'repo "' + name + '" not found', {
          hint: 'run "mup repo list" to see configured repositories',
        });
      }
      targets.push(found);
    }
  } else {
    targets.push(...enabled);
  }

  const lines: string[] = [];
  const stderrLines: string[] = [];
  const skipped: string[] = [];
  const reports: RepoReport[] = [];
  const candidates: SourceCandidate[] = [];
  let nativeTargets = 0;
  let successCount = 0;
  let total = 0;

  const lock = acquireLock('update', root);
  try {
    let hitNumber = 0;
    for (const repo of targets) {
      hitNumber += 1;
      lines.push('Hit:' + hitNumber + ' ' + repo.name + ' ' + repo.path + ' (' + repo.kind + ')');
      if (repo.kind !== 'native' && repo.kind !== 'tap') {
        stderrLines.push(
          'warning: repository "' + repo.name + '" is a cask source; the cask converter is P2, skipping',
        );
        reports.push({ name: repo.name, state: 'disabled', packages: 0 });
        continue;
      }
      nativeTargets += 1;
      const result = await syncRepo(root, repo, {
        home: homeDir(),
        hostArch: hostArch(),
        osVersion: hostOsVersion(),
      });
      if (result.meta.state === 'error') {
        stderrLines.push(
          'error: repository "' + repo.name + '" failed: ' + (result.meta.error ?? 'unknown error'),
        );
        reports.push({ name: repo.name, state: 'error', packages: 0, error: result.meta.error });
        continue;
      }
      successCount += 1;
      skipped.push(...result.skipped);
      for (const note of result.warnings) stderrLines.push('warning: ' + note);
      const repoDir = path.join(rootPaths(root).reposDir, repo.name);
      const repoIndex = readSourceIndex(repoDir);
      candidates.push({
        name: repo.name,
        priority: typeof repo.priority === 'number' ? repo.priority : 100,
        lastSyncedAt: result.meta.lastSyncedAt,
        entries: repoIndex.packages,
      });
      reports.push({ name: repo.name, state: result.meta.state, packages: result.packages });
    }

    // Repos that were not part of this run (an explicit "mup update <name>")
    // and repos that just failed must keep contributing their last good synced
    // index; otherwise one failed source silently drops every package it owned
    // from the merged index (B01: a failed source keeps its previous copy).
    const targetNames = new Set(targets.map((repo) => repo.name));
    const failedNames = new Set(
      reports.filter((report) => report.state === 'error').map((report) => report.name),
    );
    for (const repo of config.repos) {
      if (repo.kind !== 'native' && repo.kind !== 'tap') continue;
      if (targetNames.has(repo.name) && !failedNames.has(repo.name)) continue;
      const repoDir = path.join(rootPaths(root).reposDir, repo.name);
      if (!existsSync(path.join(repoDir, 'index.json'))) continue;
      let repoIndex: RepoIndex;
      try {
        repoIndex = readSourceIndex(repoDir);
      } catch (err) {
        stderrLines.push(
          'warning: could not reuse the last synced index of "' + repo.name + '": ' + (err as Error).message,
        );
        continue;
      }
      let lastSyncedAt: string | undefined;
      try {
        const meta = JSON.parse(readFileSync(path.join(repoDir, 'repo.json'), 'utf8')) as {
          lastSyncedAt?: string;
        };
        if (typeof meta.lastSyncedAt === 'string') lastSyncedAt = meta.lastSyncedAt;
      } catch {
        /* repo.json missing or damaged: keep the entry with no timestamp */
      }
      candidates.push({
        name: repo.name,
        priority: typeof repo.priority === 'number' ? repo.priority : 100,
        lastSyncedAt,
        entries: repoIndex.packages,
      });
      if (failedNames.has(repo.name)) {
        stderrLines.push(
          'warning: kept the last synced index of "' + repo.name + '" (' + String(repoIndex.packages.length) + ' package(s))',
        );
      }
    }
    if (nativeTargets > 0 && successCount === 0 && candidates.length === 0) {
      // B01: report every source's own diagnostic (invalid JSON, missing dir,
      // ...) before failing, not just the generic summary. The merged index is
      // still untouched: writeGlobalIndex is below this check.
      const diagnostics = reports
        .filter((report) => report.state === 'error')
        .map((report) => report.name + ': ' + (report.error ?? 'unknown error'));
      if (!ctx.args.global.json) {
        for (const note of stderrLines) process.stderr.write(note + '\n');
      }
      throw new MupError(EXIT.RUNTIME, 'no usable repository', {
        reason:
          'every native source failed to sync and none has a previous index' +
          (diagnostics.length > 0 ? ' — ' + diagnostics.join('; ') : ''),
        hint: 'fix the source path or index.json and run "mup update" again',
      });
    }
    const merged = mergeIndexes(candidates);
    writeGlobalIndex(root, merged.packages);
    total = Object.keys(merged.packages).length;
    for (const note of merged.warnings) stderrLines.push('warning: ' + note);
  } finally {
    lock.release();
  }

  for (const note of skipped) stderrLines.push(note);
  lines.push('Reading package lists... Done');
  lines.push(
    total + ' packages indexed from ' + candidates.length + ' repository(s) (' + skipped.length + ' skipped).',
  );
  const hadErrors = reports.some((report) => report.state === 'error');
  return {
    data: { json: { repos: reports, skipped, total }, lines, stderrLines },
    exitCode: skipped.length > 0 || hadErrors ? EXIT.PARTIAL : 0,
  };
}
