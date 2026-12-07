/**
 * mup purge (cli-spec 2.5): the remove semantics plus the user data the
 * manifest explicitly declares. The app bundle is deleted exactly like
 * "mup remove"; then purge.paths, uninstall.paths and the usual per-bundle
 * Library locations are cleaned. Data moves to ~/.Trash by default so a purge
 * stays recoverable; purge.trash=false deletes it instead.
 *
 * Every declared path is resolved and checked before the confirmation prompt,
 * so a corrupt or dangerous manifest aborts with exit 1 and nothing is
 * removed. Confirmation is required unless -y/--json; n/EOF aborts with 5.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { EXIT, MupError, isMupError } from '../../core/errors.js';
import { acquireLock } from '../../core/lock.js';
import { atomicWriteJson, ensureDir } from '../../core/atomic.js';
import { expandTilde, homeDir, isUnder, isUnsafePath, rootPaths } from '../../core/paths.js';
import { getInstalled, loadState } from '../../core/state.js';
import { readGlobalIndex } from '../../repo/global-index.js';
import { removePackage } from '../../platform/install.js';
import { confirmAction } from '../confirm.js';
import type { CommandContext, CommandOutcome } from '../types.js';

/** /Library roots a purge may touch (requirements V9 + cli-spec 2.5). */
const ALLOWED_LIBRARY_ROOTS = [
  '/Library/Application Support',
  '/Library/Caches',
  '/Library/Preferences',
  '/Library/Logs',
];

/** Directories holding per-bundle data that a purge may clean when present. */
const BUNDLE_DATA_DIRS = [
  'Library/Application Support',
  'Library/Caches',
  'Library/Containers',
  'Library/HTTPStorages',
  'Library/Logs',
  'Library/Saved Application State',
  'Library/WebKit',
];

const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

type AppAction = 'removed' | 'missing' | 'failed';
type DataAction = 'trashed' | 'missing' | 'removed' | 'failed' | 'kept';

/** Data handed to the next run when a purge is interrupted between app and data. */
interface PendingPlan {
  id: string;
  version: string;
  paths: string[];
  trash: boolean;
  /** Recorded so a recovery can still name the app after installed.json lost it. */
  appPath?: string;
}

interface RecoveryResult {
  plan: PendingPlan;
  data: DataEntry[];
  failed: FailedPackage[];
  warnings: string[];
}

interface DataEntry {
  path: string;
  action: DataAction;
}

interface PurgeResult {
  id: string;
  app: { path: string; action: AppAction };
  data: DataEntry[];
}

interface FailedPackage {
  id: string;
  code: number;
  message: string;
  hint?: string;
}

interface PurgeSpec {
  declared: string[];
  trash: boolean;
  bundleIds: string[];
}

interface PurgeTarget {
  id: string;
  version: string;
  appPath: string;
  dataPaths: string[];
  trash: boolean;
}

function invalidManifest(id: string, filePath: string, detail: string): MupError {
  return new MupError(EXIT.RUNTIME, 'invalid manifest for "' + id + '": ' + filePath, {
    reason: detail,
    hint: 'run "mup update" to re-sync the repository',
  });
}

function stringArray(value: unknown, id: string, filePath: string, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalidManifest(id, filePath, field + ' must be an array of strings');
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw invalidManifest(id, filePath, field + ' must contain non-empty strings');
    }
    out.push(item);
  }
  return out;
}

/** Read the purge/uninstall declarations of the cached manifest (lenient). */
function readPurgeSpec(filePath: string, id: string): PurgeSpec {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw invalidManifest(id, filePath, (err as Error).message);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidManifest(id, filePath, 'the manifest must be a JSON object');
  }
  const manifest = parsed as Record<string, unknown>;
  const purge = manifest.purge;
  const uninstall = manifest.uninstall;
  if (purge !== undefined && (purge === null || typeof purge !== 'object' || Array.isArray(purge))) {
    throw invalidManifest(id, filePath, 'purge must be an object');
  }
  if (uninstall !== undefined && (uninstall === null || typeof uninstall !== 'object' || Array.isArray(uninstall))) {
    throw invalidManifest(id, filePath, 'uninstall must be an object');
  }
  const purgeObject = (purge ?? {}) as Record<string, unknown>;
  const uninstallObject = (uninstall ?? {}) as Record<string, unknown>;
  return {
    declared: [
      ...stringArray(purgeObject.paths, id, filePath, 'purge.paths'),
      ...stringArray(uninstallObject.paths, id, filePath, 'uninstall.paths'),
    ],
    trash: purgeObject.trash === false ? false : true,
    bundleIds: stringArray(uninstallObject.bundleIds, id, filePath, 'uninstall.bundleIds'),
  };
}

/** Locate the cached manifest of an installed package (repos/, then the index). */
function manifestFileFor(root: string, id: string, source: string): string | null {
  const safeSource = path.basename(source);
  const candidates = [path.join(root, 'repos', safeSource, 'manifests', id + '.json')];
  const index = readGlobalIndex(root);
  const entry = index?.packages[id];
  if (entry !== undefined && typeof entry.manifestPath === 'string') {
    const relative = entry.manifestPath;
    if (!relative.startsWith('/') && !relative.split('/').includes('..')) {
      candidates.push(path.join(root, relative));
    }
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function unsafePurgePath(raw: string, id: string, reason: string): MupError {
  return new MupError(EXIT.RUNTIME, 'refusing to purge unsafe path: ' + raw, {
    reason: reason + ' (package ' + id + ')',
    hint:
      'purge only removes paths under $HOME or /Library/Application Support, Caches, Preferences and Logs; ' +
      'system locations, ".." and relative paths are never touched',
  });
}

/**
 * Review R2-2: even inside $HOME, a purge may only touch the Library tree
 * (~/Library/<name>, not ~/Library itself) or a hidden tree with at least two
 * segments (~/.config/<name>). This keeps ~/Documents, ~/Desktop, ~/.ssh and
 * ~/.zshrc out of reach even when a manifest declares them.
 */
function isAllowedHomePath(home: string, absolute: string): boolean {
  if (absolute === home || !isUnder(home, absolute)) return false;
  const segments = path.relative(home, absolute).split(path.sep).filter((part) => part.length > 0);
  if (segments.length < 2) return false;
  const first = segments[0];
  if (first === 'Library') return true;
  return first.startsWith('.');
}

/** Resolve one declared path and enforce the purge allow-list. */
function resolvePurgePath(raw: string, home: string, id: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') throw unsafePurgePath(raw, id, 'the path is empty');
  if (trimmed.includes('*') || trimmed.includes('?')) {
    throw unsafePurgePath(raw, id, 'wildcards are not supported');
  }
  if (trimmed.split('/').includes('..')) throw unsafePurgePath(raw, id, 'the path contains ".."');
  if (isUnsafePath(trimmed)) {
    throw unsafePurgePath(raw, id, 'system locations and relative paths are never purged');
  }
  const expanded = expandTilde(trimmed);
  if (!path.isAbsolute(expanded)) throw unsafePurgePath(raw, id, 'the path is not absolute');
  const absolute = path.resolve(expanded);
  if (absolute === home) throw unsafePurgePath(raw, id, 'refusing to purge the home directory itself');
  const insideHome = isAllowedHomePath(home, absolute);
  const insideLibrary = ALLOWED_LIBRARY_ROOTS.some(
    (libraryRoot) => absolute !== libraryRoot && isUnder(libraryRoot, absolute),
  );
  if (!insideHome && !insideLibrary) {
    const reason = isUnder(home, absolute)
      ? 'inside $HOME only ~/Library/<name> and hidden paths such as ~/.config/<name> may be purged'
      : 'the path is outside $HOME and the allowed /Library roots';
    throw unsafePurgePath(raw, id, reason);
  }
  return absolute;
}

/**
 * Symlink escape guard (review F1): the lexical allow-list is not enough, a
 * declared path may resolve elsewhere through a symlink. Real paths are
 * checked right before anything is removed, so a manifest cannot shadow
 * "~/Library/Application Support" onto an unrelated directory. Missing paths
 * are skipped: nothing exists to remove.
 */
function realpathOrSelf(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

function assertResolvedSafe(absolute: string, home: string, id: string, kind: string): void {
  let real: string;
  try {
    real = realpathSync(absolute);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    throw unsafePurgePath(absolute, id, 'the ' + kind + ' path cannot be resolved (' + String(code) + ')');
  }
  // Compare real paths on both sides: /tmp is a symlink to /private/tmp on
  // macOS, so a resolved path is not lexically under the unresolved $HOME.
  const realHome = realpathOrSelf(home);
  // The app bundle may live anywhere under $HOME (install.dir decides), so the
  // stricter Library/hidden rule only applies to data paths.
  const insideHome =
    kind === 'app' ? real !== realHome && isUnder(realHome, real) : isAllowedHomePath(realHome, real);
  const insideLibrary = ALLOWED_LIBRARY_ROOTS.some((libraryRoot) => {
    const realRoot = realpathOrSelf(libraryRoot);
    return real !== realRoot && isUnder(realRoot, real);
  });
  if (!insideHome && !insideLibrary) {
    throw unsafePurgePath(
      absolute,
      id,
      'the ' + kind + ' path resolves to ' + real + ', outside $HOME and the allowed /Library roots (symlink escape)',
    );
  }
}

/** Re-check every planned path against its real location before any removal. */
function verifyResolvedTargets(targets: PurgeTarget[], home: string): void {
  for (const target of targets) {
    assertResolvedSafe(target.appPath, home, target.id, 'app');
    for (const dataPath of target.dataPaths) assertResolvedSafe(dataPath, home, target.id, 'data');
  }
}

/** Usual per-bundle data locations (only existing ones are added to the plan). */
function derivedBundlePaths(home: string, bundleId: string): string[] {
  if (!BUNDLE_ID_PATTERN.test(bundleId) || bundleId.includes('..') || bundleId.length > 255) return [];
  const paths: string[] = [];
  for (const dir of BUNDLE_DATA_DIRS) {
    const suffix = dir.endsWith('Saved Application State') ? bundleId + '.savedState' : bundleId;
    paths.push(path.join(home, dir, suffix));
  }
  paths.push(path.join(home, 'Library', 'Preferences', bundleId + '.plist'));
  return paths;
}

function buildTargets(
  ctx: CommandContext,
  state: ReturnType<typeof loadState>,
  home: string,
  skipIds: Set<string>,
): { targets: PurgeTarget[]; failed: FailedPackage[]; warnings: string[] } {
  const targets: PurgeTarget[] = [];
  const failed: FailedPackage[] = [];
  const warnings: string[] = [];
  for (const id of ctx.args.positionals) {
    const record = getInstalled(state, id);
    if (record === undefined) {
      // The journal already finished this package (its record was removed by
      // the interrupted run), so a rerun is a no-op instead of exit 3.
      if (skipIds.has(id)) {
        warnings.push('note: "' + id + '" was already completed by an interrupted purge');
        continue;
      }
      failed.push({ id, code: EXIT.NOT_FOUND, message: 'package "' + id + '" is not installed' });
      continue;
    }
    const filePath = manifestFileFor(ctx.root, id, record.source);
    if (filePath === null) {
      warnings.push('warning: no cached manifest for "' + id + '"; only the app bundle will be purged');
    }
    const spec: PurgeSpec = filePath !== null ? readPurgeSpec(filePath, id) : { declared: [], trash: true, bundleIds: [] };
    const seen = new Set<string>();
    const dataPaths: string[] = [];
    const add = (absolute: string): void => {
      if (!seen.has(absolute)) {
        seen.add(absolute);
        dataPaths.push(absolute);
      }
    };
    for (const raw of spec.declared) add(resolvePurgePath(raw, home, id));
    // bundleIds: the manifest declaration plus the installed bundle's own id.
    const bundleIds = [...spec.bundleIds];
    if (typeof record.bundleId === 'string' && record.bundleId !== '') bundleIds.push(record.bundleId);
    const derivedSeen = new Set<string>();
    for (const bundleId of bundleIds) {
      if (derivedSeen.has(bundleId)) continue;
      derivedSeen.add(bundleId);
      for (const candidate of derivedBundlePaths(home, bundleId)) {
        if (existsSync(candidate)) add(candidate);
      }
    }
    targets.push({ id, version: record.version, appPath: record.path, dataPaths, trash: spec.trash });
  }
  return { targets, failed, warnings };
}

function describeDataAction(entry: DataEntry): string {
  if (entry.action === 'trashed') return 'Trashed ' + entry.path;
  if (entry.action === 'removed') return 'Deleted ' + entry.path;
  if (entry.action === 'kept') return 'Kept ' + entry.path;
  if (entry.action === 'failed') return 'Failed: ' + entry.path;
  return 'Already missing: ' + entry.path;
}

/** $MUP_ROOT/state/purge-pending.json: the plan of an unfinished data phase. */
function pendingFile(root: string): string {
  return path.join(rootPaths(root).stateDir, 'purge-pending.json');
}

function writePending(root: string, plan: PendingPlan): void {
  ensureDir(rootPaths(root).stateDir);
  atomicWriteJson(pendingFile(root), {
    schemaVersion: 1,
    id: plan.id,
    version: plan.version,
    paths: plan.paths,
    trash: plan.trash,
    ...(plan.appPath !== undefined ? { appPath: plan.appPath } : {}),
  });
}

function clearPending(root: string): void {
  try {
    unlinkSync(pendingFile(root));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

function corruptPending(file: string, reason: string): MupError {
  return new MupError(EXIT.RUNTIME, 'corrupt purge journal: ' + file, {
    reason,
    hint: 'delete the file to discard the interrupted purge record',
  });
}

function readPending(root: string): PendingPlan | null {
  const file = pendingFile(root);
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw corruptPending(file, (err as Error).message);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw corruptPending(file, 'the journal must be a JSON object');
  }
  const object = parsed as Record<string, unknown>;
  const { id, paths } = object;
  if (typeof id !== 'string' || id === '') throw corruptPending(file, 'the journal has no package id');
  if (!Array.isArray(paths) || !paths.every((entry) => typeof entry === 'string')) {
    throw corruptPending(file, 'paths must be an array of strings');
  }
  return {
    id,
    version: typeof object.version === 'string' ? object.version : '',
    paths: paths as string[],
    trash: object.trash !== false,
    ...(typeof object.appPath === 'string' ? { appPath: object.appPath } : {}),
  };
}

/**
 * Finish a previous run: remove/trash the journaled data paths, then drop the
 * journal. Re-validated here because the manifest or the disk may have changed
 * since the plan was written.
 */
function recoverPending(root: string, home: string, plan: PendingPlan): RecoveryResult {
  const data: DataEntry[] = [];
  const failed: FailedPackage[] = [];
  const warnings: string[] = ['note: resuming an interrupted purge for "' + plan.id + '"'];
  const remaining: string[] = [];
  for (const raw of plan.paths) {
    let absolute: string;
    try {
      absolute = resolvePurgePath(raw, home, plan.id);
      assertResolvedSafe(absolute, home, plan.id, 'data');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failed.push({
        id: plan.id,
        code: isMupError(err) ? err.code : EXIT.RUNTIME,
        message,
        hint: 'the journal keeps this path; fix the manifest or the path and rerun "mup purge ' + plan.id + '"',
      });
      remaining.push(raw);
      continue;
    }
    if (!existsSync(absolute)) {
      data.push({ path: absolute, action: 'missing' });
      continue;
    }
    try {
      if (plan.trash) {
        const destination = trashPath(absolute, home);
        data.push({ path: absolute, action: 'trashed' });
        warnings.push('note: trashed ' + absolute + ' -> ' + destination);
      } else {
        rmSync(absolute, { recursive: true, force: false });
        data.push({ path: absolute, action: 'removed' });
      }
    } catch (err) {
      const message =
        'failed to ' + (plan.trash ? 'trash ' : 'delete ') + absolute + ': ' + (err instanceof Error ? err.message : String(err));
      data.push({ path: absolute, action: 'failed' });
      failed.push({
        id: plan.id,
        code: EXIT.RUNTIME,
        message,
        hint: 'the journal keeps this path; fix the permissions and rerun "mup purge ' + plan.id + '"',
      });
      remaining.push(raw);
    }
  }
  // Review F14: a partially recovered plan keeps only the paths that still
  // need work, so the next run retries them instead of paths already cleaned.
  if (failed.length === 0) clearPending(root);
  else writePending(root, { ...plan, paths: remaining });
  return { plan, data, failed, warnings };
}

function timestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

/** Move one path into ~/.Trash, keeping its basename (timestamp on collision). */
function trashPath(source: string, home: string): string {
  const trashDir = path.join(home, '.Trash');
  mkdirSync(trashDir, { recursive: true });
  const base = path.basename(source);
  let candidate = path.join(trashDir, base);
  if (existsSync(candidate)) {
    const stamp = timestamp(new Date());
    candidate = path.join(trashDir, base + '.' + stamp);
    let counter = 2;
    while (existsSync(candidate)) {
      candidate = path.join(trashDir, base + '.' + stamp + '.' + String(counter));
      counter += 1;
    }
  }
  renameSync(source, candidate);
  return candidate;
}

function exitCodeFor(succeeded: number, failed: FailedPackage[]): number {
  if (failed.length === 0) return EXIT.OK;
  if (succeeded > 0) return EXIT.PARTIAL;
  return failed[0].code;
}

/** Review F13: every failure is printed from this one place, exactly once. */
function appendFailedErrors(stderrLines: string[], failed: FailedPackage[]): void {
  for (const item of failed) {
    stderrLines.push('error: ' + item.message);
    if (item.hint !== undefined) stderrLines.push('  hint: ' + item.hint);
  }
}

function describePlan(targets: PurgeTarget[]): string {
  const lines = ['The following paths will be purged:'];
  for (const target of targets) {
    lines.push('  app  ' + target.appPath + '   (' + target.id + ' ' + target.version + ')');
    for (const dataPath of target.dataPaths) lines.push('  data ' + dataPath);
  }
  return lines.join('\n');
}

export function runPurge(ctx: CommandContext): CommandOutcome {
  const root = ctx.root;
  const home = homeDir();
  const keepUserData = ctx.args.options['keep-user-data'] === true;
  const lines: string[] = [];
  const stderrLines: string[] = [];
  const failed: FailedPackage[] = [];
  const results: PurgeResult[] = [];
  const keptData: string[] = [];
  const completed = new Set<string>();
  const recovered = new Map<string, RecoveryResult>();

  // A journal from an interrupted purge is finished first: that plan was
  // already confirmed, so it is not prompted for again. Recovery errors keep
  // the file so the next run can retry.
  //
  // Review R2-1/R2-2: recovery mutates data, so it must never run under
  // --dry-run (which promises zero changes) or --keep-user-data (which asks
  // for exactly the data to survive). Both keep the journal for a later run.
  const pending = readPending(root);
  if (pending !== null) {
    if (keepUserData) {
      stderrLines.push(
        'note: an interrupted purge for "' + pending.id + '" is on hold because of --keep-user-data; rerun without it to finish',
      );
    } else if (ctx.dryRun) {
      lines.push('Would resume interrupted purge for ' + pending.id + ' (' + String(pending.paths.length) + ' path(s))');
    } else {
      const recoveryLock = acquireLock('purge', root);
      let recovery: RecoveryResult;
      try {
        recovery = recoverPending(root, home, pending);
      } finally {
        recoveryLock.release();
      }
      recovered.set(recovery.plan.id, recovery);
      completed.add(recovery.plan.id);
      lines.push('Resumed interrupted purge for ' + recovery.plan.id + (recovery.plan.version ? ' (' + recovery.plan.version + ')' : ''));
      for (const entry of recovery.data) lines.push('  ' + describeDataAction(entry));
      for (const warning of recovery.warnings) stderrLines.push(warning);
      for (const item of recovery.failed) failed.push(item);
    }
  }

  const state = loadState(root);
  const built = buildTargets(ctx, state, home, completed);
  const targets = built.targets;
  for (const item of built.failed) failed.push(item);
  for (const warning of built.warnings) stderrLines.push(warning);
  for (const item of failed) {
    if (item.code === EXIT.NOT_FOUND) {
      stderrLines.push(
        'note: user data declared by "' + item.id + '" is not removed; an installed.json record is required to locate it',
      );
    }
  }

  // Review F1: verify the real location of every existing path before the
  // confirmation prompt and before anything is touched, so a symlinked path
  // aborts with exit 1 and zero changes.
  verifyResolvedTargets(targets, home);

  if (ctx.dryRun) {
    for (const target of targets) {
      const data = target.dataPaths.map((p) => ({
        path: p,
        action: (keepUserData ? 'kept' : existsSync(p) ? (target.trash ? 'trashed' : 'removed') : 'missing') as DataAction,
      }));
      if (keepUserData) for (const p of target.dataPaths) keptData.push(p);
      const appMissing = !existsSync(target.appPath);
      results.push({ id: target.id, app: { path: target.appPath, action: appMissing ? 'missing' : 'removed' }, data });
      lines.push('Purging ' + target.id + ' (' + target.version + ') (dry run)');
      lines.push('  App:');
      lines.push('    ' + (appMissing ? 'Already missing: ' : 'Would remove ') + target.appPath);
      lines.push('  Data:');
      if (data.length === 0) lines.push('    (none declared)');
      for (const entry of data) {
        const verb = keepUserData
          ? 'Would keep '
          : entry.action === 'missing'
            ? 'Already missing: '
            : entry.action === 'trashed'
              ? 'Would trash '
              : 'Would delete ';
        lines.push('    ' + verb + entry.path);
      }
    }
    lines.push('Dry run: nothing was changed.');
    appendFailedErrors(stderrLines, failed);
    const data = { purged: results, failed, dryRun: true, ...(keepUserData ? { kept: keptData } : {}) };
    return { data: { json: data, lines, stderrLines }, exitCode: exitCodeFor(0, failed) };
  }

  let succeeded = 0;
  if (targets.length > 0) {
    const proceed = confirmAction({
      yes: ctx.yes,
      json: ctx.json,
      question: describePlan(targets) + '\nProceed?',
    });
    if (!proceed) {
      throw new MupError(EXIT.CANCELLED, 'Aborted.', { hint: 'pass -y to assume yes' });
    }

    const lock = acquireLock('purge', root);
    try {
      for (const target of targets) {
        const result: PurgeResult = {
          id: target.id,
          app: { path: target.appPath, action: 'removed' },
          data: [],
        };
        lines.push('Purging ' + target.id + ' (' + target.version + ')');
        lines.push('  App:');
        try {
          const outcome = removePackage({ id: target.id, root });
          const missing = outcome.alreadyMissing;
          result.app = { path: outcome.path, action: missing ? 'missing' : 'removed' };
          lines.push('    ' + (missing ? 'Already missing: ' : 'Removed ') + outcome.path);
          for (const warning of outcome.warnings) {
            if (!missing) stderrLines.push('warning: ' + warning);
          }
        } catch (err) {
          const code = isMupError(err) ? err.code : EXIT.RUNTIME;
          const message = err instanceof Error ? err.message : String(err);
          const hint = isMupError(err) ? err.hint : undefined;
          result.app = { path: target.appPath, action: 'failed' };
          lines.push('    Failed: ' + target.appPath);
          failed.push({ id: target.id, code, message, hint });
          results.push(result);
          continue;
        }
        succeeded += 1;

        lines.push('  Data:');
        if (target.dataPaths.length === 0) lines.push('    (none declared)');
        if (keepUserData) {
          for (const dataPath of target.dataPaths) {
            keptData.push(dataPath);
            result.data.push({ path: dataPath, action: 'kept' });
            lines.push('    Kept: ' + dataPath);
          }
          results.push(result);
          continue;
        }
        // Journal the data plan before touching it (review F2): a crash between
        // the app removal and the data cleanup is finished by the next purge.
        const journaled = target.dataPaths.length > 0;
        let dataPhaseFailed = false;
        if (journaled) {
          writePending(root, {
            id: target.id,
            version: target.version,
            paths: target.dataPaths,
            trash: target.trash,
            appPath: target.appPath,
          });
        }
        for (const dataPath of target.dataPaths) {
          if (!existsSync(dataPath)) {
            result.data.push({ path: dataPath, action: 'missing' });
            lines.push('    Already missing: ' + dataPath);
            continue;
          }
          try {
            if (target.trash) {
              const destination = trashPath(dataPath, home);
              result.data.push({ path: dataPath, action: 'trashed' });
              lines.push('    Trashed ' + dataPath + ' -> ' + destination);
            } else {
              rmSync(dataPath, { recursive: true, force: false });
              result.data.push({ path: dataPath, action: 'removed' });
              lines.push('    Deleted ' + dataPath);
            }
          } catch (err) {
            const message =
              'failed to ' + (target.trash ? 'trash ' : 'delete ') + dataPath + ': ' +
              (err instanceof Error ? err.message : String(err));
            result.data.push({ path: dataPath, action: 'failed' });
            lines.push('    Failed: ' + dataPath);
            failed.push({ id: target.id, code: EXIT.RUNTIME, message });
            dataPhaseFailed = true;
          }
        }
        // Only a fully finished data phase drops the journal; a failure keeps it
        // so the next purge retries the remaining paths.
        if (journaled && !dataPhaseFailed) clearPending(root);
        results.push(result);
      }
    } finally {
      lock.release();
    }
  }

  // Review F14: a package finished by the journal must be reported like any
  // other purge. When installed.json still has its record the app was removed
  // by the loop above, so only the recovered data entries are folded in; when
  // the record is gone the recovery itself is the whole result. Counting it as
  // a success also turns a partially failed recovery into exit 10, not the
  // first failure's code.
  for (const recovery of recovered.values()) {
    const existing = results.find((result) => result.id === recovery.plan.id);
    if (existing === undefined) {
      results.push({
        id: recovery.plan.id,
        app: { path: recovery.plan.appPath ?? '', action: 'missing' },
        data: recovery.data,
      });
      succeeded += 1;
      continue;
    }
    const seenPaths = new Set<string>();
    const merged: DataEntry[] = [];
    for (const entry of [...recovery.data, ...existing.data]) {
      if (seenPaths.has(entry.path)) continue;
      seenPaths.add(entry.path);
      merged.push(entry);
    }
    existing.data = merged;
  }

  if (targets.length === 0 && results.length === 0) {
    appendFailedErrors(stderrLines, failed);
    return { data: { json: { purged: results, failed }, lines, stderrLines }, exitCode: exitCodeFor(0, failed) };
  }

  const trashed = results.reduce((sum, result) => sum + result.data.filter((entry) => entry.action === 'trashed').length, 0);
  const deleted = results.reduce((sum, result) => sum + result.data.filter((entry) => entry.action === 'removed').length, 0);
  const missing = results.reduce((sum, result) => sum + result.data.filter((entry) => entry.action === 'missing').length, 0);
  const kept = results.reduce((sum, result) => sum + result.data.filter((entry) => entry.action === 'kept').length, 0);
  lines.push(
    'Purged ' + String(succeeded) + ' package(s); ' + String(trashed) + ' path(s) moved to the Trash, ' +
      String(deleted) + ' deleted, ' + String(missing) + ' missing' + (kept > 0 ? ', ' + String(kept) + ' kept.' : '.'),
  );
  appendFailedErrors(stderrLines, failed);
  const data = {
    purged: results,
    failed,
    ...(keptData.length > 0 ? { kept: keptData } : {}),
  };
  return { data: { json: data, lines, stderrLines }, exitCode: exitCodeFor(succeeded, failed) };
}
