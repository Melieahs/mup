/**
 * Version backups (P1): before an upgrade replaces an installed .app, the old
 * bundle is copied to $MUP_ROOT/backups/<id>/<version>/<Bundle>.app with ditto
 * so extended attributes survive. A failed replace restores that copy; one
 * backup per package is kept by default and autoremove deletes the rest.
 */

import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { InstalledRecord } from '../types.js';
import { ensureDir } from '../core/atomic.js';
import { EXIT, MupError } from '../core/errors.js';
import { assertValidId, isValidId } from '../core/id.js';
import { rootPaths } from '../core/paths.js';
import { assertSafeVersion, isValidVersion } from '../core/version.js';
import { copyApp, pathExists } from './fsx.js';

export interface BackupRequest {
  root: string;
  id: string;
  /** version of the bundle on disk before the upgrade (not the record version) */
  version: string;
  appPath: string;
}

export interface BackupEntry {
  id: string;
  version: string;
  /** backups/<id>/<version> */
  dir: string;
  /** absolute path of the backed up .app inside dir */
  appPath: string;
  bundleName: string;
}

/**
 * backups/<id>/<version>. Both segments become directories, so a forged id or
 * version ("../../evil") must fail here instead of escaping the backup tree:
 * versions come from manifests and the CFBundleShortVersionString on disk.
 */
export function backupVersionDir(root: string, id: string, version: string): string {
  assertValidId(id, 'backup path');
  assertSafeVersion(version, 'backup of ' + id);
  return path.join(rootPaths(root).backupsDir, id, version);
}

/** Copy one installed .app into the backup tree; returns the resulting entry. */
export function backupApp(req: BackupRequest): BackupEntry {
  if (!pathExists(req.appPath)) {
    throw new MupError(EXIT.VERIFY, 'cannot back up ' + req.id + ': ' + req.appPath + ' is missing', {
      hint: 'run "mup remove ' + req.id + '" and install it again',
    });
  }
  const bundleName = path.basename(req.appPath);
  const dir = backupVersionDir(req.root, req.id, req.version);
  ensureDir(dir);
  const target = path.join(dir, bundleName);
  if (pathExists(target)) rmSync(target, { recursive: true, force: true });
  copyApp(req.appPath, target);
  return {
    id: req.id,
    version: req.version,
    dir,
    appPath: target,
    bundleName,
  };
}

function appsIn(versionDir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(versionDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name.endsWith('.app'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  return names.map((name) => path.join(versionDir, name));
}

/** Every backup of one package, newest version first. */
export function listBackups(root: string, id: string): BackupEntry[] {
  assertValidId(id, 'backup path');
  const rootDir = path.join(rootPaths(root).backupsDir, id);
  let versions: string[];
  try {
    versions = readdirSync(rootDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const entries: BackupEntry[] = [];
  for (const version of versions) {
    // Directory names are attacker-influenced (a forged bundle version); a name
    // that is not a valid version is skipped, never joined into a path.
    if (!isValidVersion(version)) continue;
    const dir = path.join(rootDir, version);
    for (const appPath of appsIn(dir)) {
      entries.push({ id, version, dir, appPath, bundleName: path.basename(appPath) });
    }
  }
  return entries.sort((a, b) => b.version.localeCompare(a.version));
}

/** The backup of an exact version, if it exists. */
export function findBackup(root: string, id: string, version: string): BackupEntry | null {
  return listBackups(root, id).find((entry) => entry.version === version) ?? null;
}

/** Restore a backup over targetPath (replacing whatever is there). */
export function restoreBackup(entry: BackupEntry, targetPath: string): void {
  ensureDir(path.dirname(targetPath));
  rmSync(targetPath, { recursive: true, force: true });
  copyApp(entry.appPath, targetPath);
}

/** Delete every backup version of one package except the listed ones. */
export function pruneBackups(root: string, id: string, keepVersions: string[]): string[] {
  assertValidId(id, 'backup path');
  const keep = new Set(keepVersions);
  const rootDir = path.join(rootPaths(root).backupsDir, id);
  const removed: string[] = [];
  for (const entry of listBackups(root, id)) {
    if (keep.has(entry.version)) continue;
    if (removed.includes(entry.dir)) continue;
    rmSync(entry.dir, { recursive: true, force: true });
    removed.push(entry.dir);
  }
  if (existsSync(rootDir) && readdirSync(rootDir).length === 0) {
    rmSync(rootDir, { recursive: true, force: true });
  }
  return removed;
}

/**
 * Total bytes of a file or directory tree (missing paths are 0).
 *
 * lstat, not stat: a symbolic link counts as 0 bytes and is never followed, so
 * a link inside the backup/cache tree cannot make autoremove measure (or later
 * delete) something outside it.
 */
export function pathSize(target: string): number {
  let stat;
  try {
    stat = lstatSync(target);
  } catch {
    return 0;
  }
  if (stat.isSymbolicLink()) return 0;
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  let total = 0;
  let names: string[];
  try {
    names = readdirSync(target);
  } catch {
    return 0;
  }
  for (const name of names) total += pathSize(path.join(target, name));
  return total;
}

export interface BackupPrunePlan {
  removed: string[];
  bytes: number;
}

/**
 * Drop every backup that does not match the version currently installed for
 * that package (autoremove). Orphaned backup trees (package no longer
 * installed) are removed entirely.
 */
export function planBackupPrune(
  root: string,
  installed: Record<string, InstalledRecord>,
): BackupPrunePlan {
  const backupsDir = rootPaths(root).backupsDir;
  let ids: string[];
  try {
    ids = readdirSync(backupsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name);
  } catch {
    return { removed: [], bytes: 0 };
  }
  const removed: string[] = [];
  let bytes = 0;
  for (const id of ids) {
    // Only directories named like a package can belong to mup; anything else
    // was not created by mup and is left alone.
    if (!isValidId(id)) continue;
    const record = installed[id];
    const packageDir = path.join(backupsDir, id);
    if (record === undefined) {
      // Orphaned package: autoremove removes the whole backups/<id> tree, so
      // the plan names that directory instead of its individual versions.
      removed.push(packageDir);
      bytes += pathSize(packageDir);
      continue;
    }
    const keep = new Set([record.version]);
    let versions: string[];
    try {
      versions = readdirSync(packageDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => entry.name);
    } catch {
      continue;
    }
    for (const version of versions) {
      if (!isValidVersion(version)) continue;
      if (keep.has(version)) continue;
      const dir = path.join(packageDir, version);
      removed.push(dir);
      bytes += pathSize(dir);
    }
  }
  return { removed, bytes };
}
