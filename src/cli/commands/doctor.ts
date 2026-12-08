/**
 * mup doctor (P1): a read-only environment and state self-check.
 *
 * One command answers "why is install/upgrade failing": the data directory,
 * config.json, every configured source, the state lock, free disk space, the
 * external macOS tools, installed.json against the bundles on disk, and the
 * size of the artifact cache. Each item becomes one [PASS]/[WARN]/[FAIL] line,
 * the last line is the count summary, and any FAIL exits 1.
 *
 * The only write is creating a missing $MUP_ROOT (the command cannot inspect a
 * directory that does not exist); --dry-run is accepted globally and changes
 * nothing because the check is read-only by design.
 */

import { mkdirSync, readFileSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { installDirOf, loadConfig } from '../../core/config.js';
import { EXIT, isMupError } from '../../core/errors.js';
import { lockFilePath } from '../../core/lock.js';
import { rootPaths } from '../../core/paths.js';
import { getInstalled, installedIds, loadState } from '../../core/state.js';
import type { Config, InstalledState, LockInfo } from '../../types.js';
import { commandAvailable } from '../../platform/exec.js';
import { isDirectory, isWritable, pathExists, topLevelApps } from '../../platform/fsx.js';
import { pathSize } from '../../platform/backup.js';
import { fetchRepoIndex, isHttpsSource } from '../../repo/http-source.js';
import { readSourceIndex, repoSourcePath } from '../../repo/source-index.js';
import { formatBytes } from '../progress.js';
import type { CommandContext, CommandOutcome } from '../types.js';

export type DoctorStatus = 'PASS' | 'WARN' | 'FAIL';

export interface DoctorCheck {
  name: string;
  status: DoctorStatus;
  detail: string;
  hint?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  summary: { pass: number; warn: number; fail: number };
}

/** Disk space below this is reported as a warning (2 GiB). */
export const MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;

/** Network probes must not hang doctor; an unreachable https source is a WARN. */
export const SOURCE_TIMEOUT_MS = 5000;

export const REQUIRED_TOOLS = ['hdiutil', 'codesign', 'spctl', 'plutil'] as const;

function pass(name: string, detail: string): DoctorCheck {
  return { name, status: 'PASS', detail };
}

function warn(name: string, detail: string, hint?: string): DoctorCheck {
  const check: DoctorCheck = { name, status: 'WARN', detail };
  if (hint !== undefined) check.hint = hint;
  return check;
}

function fail(name: string, detail: string, hint?: string): DoctorCheck {
  const check: DoctorCheck = { name, status: 'FAIL', detail };
  if (hint !== undefined) check.hint = hint;
  return check;
}

/** Human-readable error text without a stack trace (B18/F8). */
function describeError(err: unknown): { detail: string; hint?: string } {
  if (isMupError(err)) return { detail: err.message, hint: err.hint };
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    const detail =
      typeof code === 'string' && !err.message.includes(code) ? err.message + ' (' + code + ')' : err.message;
    return { detail };
  }
  return { detail: String(err) };
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH: no such process; EPERM: another user owns the pid, so it is alive.
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function checkDataDirectory(root: string): DoctorCheck {
  if (pathExists(root)) {
    if (!isDirectory(root)) {
      return fail('data directory', root + ' is not a directory', 'move it aside or set MUP_ROOT to another directory');
    }
    if (!isWritable(root)) {
      return fail('data directory', root + ' is not writable', 'fix the permissions of $MUP_ROOT (chmod u+w ' + root + ')');
    }
    return pass('data directory', root);
  }
  try {
    mkdirSync(root, { recursive: true });
  } catch (err) {
    const { detail, hint } = describeError(err);
    return fail('data directory', 'cannot create ' + root + ': ' + detail, hint ?? 'create the directory or point MUP_ROOT at a writable location');
  }
  if (!isWritable(root)) {
    return fail('data directory', 'created ' + root + ' but it is not writable', 'fix the permissions of $MUP_ROOT');
  }
  return pass('data directory', 'created ' + root);
}

function checkConfig(root: string): { check: DoctorCheck; config: Config | null } {
  try {
    const loaded = loadConfig(root);
    return {
      check: pass('config', loaded.exists ? 'parsed ' + loaded.path : 'no config.json yet (using defaults)'),
      config: loaded.config,
    };
  } catch (err) {
    const { detail, hint } = describeError(err);
    // Review F12: the parse/validation reason lives in MupError.reason; without
    // it the FAIL line only says the config is broken, not why.
    const reason = isMupError(err) ? err.reason : undefined;
    const fullDetail =
      reason !== undefined && reason.length > 0 && !detail.includes(reason) ? detail + ': ' + reason : detail;
    return {
      check: fail('config', fullDetail, hint ?? 'fix or delete ' + rootPaths(root).configFile),
      config: null,
    };
  }
}

/**
 * One check per enabled source. A local native source must have a readable
 * index.json (a FAIL: it can never be synced), while a network failure on an
 * https source is only a WARN (offline is a normal state, not a broken install).
 */
async function checkSources(config: Config | null): Promise<DoctorCheck[]> {
  if (config === null) {
    return [warn('sources', 'not checked because config.json could not be parsed', 'fix config.json first')];
  }
  const repos = config.repos.filter((repo) => repo.enabled !== false);
  if (repos.length === 0) return [pass('sources', 'no repositories configured')];

  const checks: DoctorCheck[] = [];
  for (const repo of repos) {
    const name = 'source ' + repo.name;
    if (repo.kind !== 'native') {
      checks.push(warn(name, repo.kind + ' repositories are not checked by doctor'));
      continue;
    }
    if (isHttpsSource(repo.path)) {
      try {
        const fetched = await fetchRepoIndex(repo.path, { timeoutMs: SOURCE_TIMEOUT_MS });
        const count = fetched.index === undefined ? 0 : fetched.index.packages.length;
        checks.push(pass(name, 'https index.json reachable (' + count + ' package(s))'));
      } catch (err) {
        const { detail, hint } = describeError(err);
        checks.push(warn(name, 'unreachable: ' + detail, hint ?? 'run "mup update" once the network is back'));
      }
      continue;
    }

    let sourceDir: string;
    try {
      sourceDir = repoSourcePath(repo.path);
    } catch (err) {
      const { detail, hint } = describeError(err);
      checks.push(fail(name, detail, hint ?? 'register the source again with "mup repo add"'));
      continue;
    }
    if (!isDirectory(sourceDir)) {
      checks.push(fail(name, 'source directory is missing: ' + sourceDir, 'restore the directory or "mup repo remove ' + repo.name + '"'));
      continue;
    }
    const indexPath = path.join(sourceDir, 'index.json');
    if (!pathExists(indexPath)) {
      checks.push(fail(name, 'index.json is missing: ' + indexPath, 'restore index.json or remove the repository'));
      continue;
    }
    try {
      const index = readSourceIndex(sourceDir);
      checks.push(pass(name, sourceDir + ' (' + index.packages.length + ' package(s))'));
    } catch (err) {
      const { detail, hint } = describeError(err);
      checks.push(fail(name, detail, hint ?? 'fix index.json; "mup update" keeps the last good copy'));
    }
  }
  return checks;
}

function checkLock(root: string): DoctorCheck {
  const file = lockFilePath(root);
  if (!pathExists(file)) return pass('lock', 'no lock file');
  let info: Partial<LockInfo> | null = null;
  try {
    info = JSON.parse(readFileSync(file, 'utf8')) as Partial<LockInfo>;
  } catch {
    info = null;
  }
  if (info === null || typeof info.pid !== 'number') {
    return warn('lock', 'unreadable lock file: ' + file, 'delete it if no mup process is running');
  }
  const command = typeof info.command === 'string' ? info.command : 'unknown';
  if (!pidAlive(info.pid)) {
    return warn(
      'lock',
      'stale lock from pid ' + info.pid + ' (' + command + '); the process is gone',
      'delete ' + file + ' or let the next mup command remove it',
    );
  }
  return pass('lock', 'held by pid ' + info.pid + ' (' + command + ')');
}

function checkDiskSpace(root: string): DoctorCheck {
  try {
    const stats = statfsSync(root);
    const free = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isFinite(free) || free <= 0) return warn('disk space', 'could not read free disk space');
    const detail = formatBytes(free) + ' free';
    if (free < MIN_FREE_BYTES) {
      return warn('disk space', detail, 'free at least 2 GB before installing a large .app');
    }
    return pass('disk space', detail);
  } catch (err) {
    const { detail } = describeError(err);
    return warn('disk space', 'could not read free disk space: ' + detail);
  }
}

function checkTools(): DoctorCheck {
  const missing = REQUIRED_TOOLS.filter((tool) => !commandAvailable(tool));
  if (missing.length === 0) return pass('tools', REQUIRED_TOOLS.join(', ') + ' found');
  return warn(
    'tools',
    'missing: ' + missing.join(', '),
    'dmg and iso installs need hdiutil; signature checks use codesign/spctl; bundle metadata uses plutil',
  );
}

function checkInstalledState(root: string, config: Config | null): DoctorCheck {
  let state: InstalledState;
  try {
    state = loadState(root);
  } catch (err) {
    const { detail, hint } = describeError(err);
    return fail('installed state', detail, hint ?? 'inspect installed.json; keep a backup before repairing it');
  }
  const ids = installedIds(state);
  const recordPaths = new Map<string, string>();
  const missing: string[] = [];
  for (const id of ids) {
    const record = getInstalled(state, id);
    if (record === undefined || typeof record.path !== 'string' || !pathExists(record.path)) {
      missing.push(id);
    } else {
      recordPaths.set(id, path.resolve(record.path));
    }
  }

  // Orphaned bundles need install.dir; a broken config was already reported, so
  // the orphan scan is simply skipped in that case.
  let installDir: string | null = null;
  let orphaned: string[] = [];
  if (config !== null) {
    try {
      installDir = installDirOf(config);
      const managed = new Set(recordPaths.values());
      orphaned = topLevelApps(installDir)
        .filter((appPath) => !managed.has(path.resolve(appPath)))
        .map((appPath) => path.basename(appPath));
    } catch {
      /* reported by the config check */
    }
  }

  // Review R2: an unmanaged bundle is normal (another installer, a manual
  // drag), so it no longer turns this check into a WARN. Only a recorded
  // bundle that disappeared is a real problem worth a warning/hint.
  if (missing.length > 0) {
    return warn(
      'installed state',
      ids.length + ' installed package(s), ' + missing.length + ' recorded bundle(s) missing',
      'reinstall a missing package, or "mup remove" to drop a stale record',
    );
  }
  const base = ids.length === 0 ? 'no packages installed' : ids.length + ' installed package(s), all present';
  const orphanNote =
    orphaned.length > 0 && installDir !== null
      ? orphaned.length + ' bundle(s) in ' + installDir + ' are not managed by mup'
      : null;
  return pass('installed state', orphanNote === null ? base : base + '; ' + orphanNote);
}

function checkCache(root: string): DoctorCheck {
  const cacheDir = rootPaths(root).cacheDir;
  const bytes = pathSize(cacheDir);
  return pass('cache', bytes === 0 ? '0 B' : formatBytes(bytes) + ' in ' + cacheDir);
}

export function summarize(checks: DoctorCheck[]): DoctorReport {
  const summary = { pass: 0, warn: 0, fail: 0 };
  for (const check of checks) {
    if (check.status === 'PASS') summary.pass += 1;
    else if (check.status === 'WARN') summary.warn += 1;
    else summary.fail += 1;
  }
  return { checks, summary };
}

/** One "[STATUS] name: detail" line per check, a hint line under advice, then the summary. */
export function renderReport(report: DoctorReport): string[] {
  const lines: string[] = [];
  for (const check of report.checks) {
    lines.push('[' + check.status + '] ' + check.name + ': ' + check.detail);
    if (check.hint !== undefined) lines.push('  hint: ' + check.hint);
  }
  lines.push(report.summary.pass + ' passed, ' + report.summary.warn + ' warnings, ' + report.summary.fail + ' failed');
  return lines;
}

export async function runDoctor(ctx: CommandContext): Promise<CommandOutcome> {
  const root = ctx.root;
  const checks: DoctorCheck[] = [checkDataDirectory(root)];

  const { check: configCheck, config } = checkConfig(root);
  checks.push(configCheck);
  checks.push(...(await checkSources(config)));

  checks.push(checkLock(root));
  checks.push(checkDiskSpace(root));
  checks.push(checkTools());
  checks.push(checkInstalledState(root, config));
  checks.push(checkCache(root));

  const report = summarize(checks);
  return {
    data: { json: report, lines: renderReport(report) },
    exitCode: report.summary.fail > 0 ? EXIT.RUNTIME : EXIT.OK,
  };
}
