import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  backupApp,
  backupVersionDir,
  findBackup,
  listBackups,
  pathSize,
  planBackupPrune,
  pruneBackups,
  restoreBackup,
} from '../../src/platform/backup.js';
import type { InstalledRecord } from '../../src/types.js';

let root: string;
let appsDir: string;

beforeEach(() => {
  const home = mkdtempSync(path.join(tmpdir(), 'mup-backup-'));
  root = path.join(home, '.mup');
  appsDir = path.join(home, 'Applications');
  mkdirSync(appsDir, { recursive: true });
});

afterEach(() => {
  rmSync(path.dirname(root), { recursive: true, force: true });
});

function makeApp(name: string, marker: string): string {
  const app = path.join(appsDir, name);
  mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(path.join(app, 'Contents', 'MacOS', 'marker.txt'), marker);
  return app;
}

function record(version: string, appPath: string): InstalledRecord {
  return {
    version,
    source: 'local',
    installedAt: '2026-01-01T00:00:00.000Z',
    path: appPath,
    artifactIndex: 0,
  };
}

describe('backupApp', () => {
  it('copies the bundle under backups/<id>/<version>', () => {
    const app = makeApp('Hello.app', 'one');
    const entry = backupApp({ root, id: 'hello', version: '1.0.0', appPath: app });
    expect(entry.dir).toBe(path.join(root, 'backups', 'hello', '1.0.0'));
    expect(entry.appPath).toBe(path.join(root, 'backups', 'hello', '1.0.0', 'Hello.app'));
    expect(readFileSync(path.join(entry.appPath, 'Contents', 'MacOS', 'marker.txt'), 'utf8')).toBe('one');
    expect(findBackup(root, 'hello', '1.0.0')?.appPath).toBe(entry.appPath);
  });

  it('rejects an id or version that would escape the backup tree', () => {
    const app = makeApp('Hello.app', 'one');
    expect(() => backupApp({ root, id: 'hello', version: '../../evil', appPath: app })).toThrow(/invalid version/);
    expect(() => backupApp({ root, id: 'hello', version: 'a/b', appPath: app })).toThrow(/invalid version/);
    expect(() => backupApp({ root, id: 'a/b', version: '1.0.0', appPath: app })).toThrow(/invalid package id/);
    expect(() => backupVersionDir(root, 'hello', '../../evil')).toThrow(/invalid version/);
    expect(() => backupVersionDir(root, '../x', '1.0.0')).toThrow(/invalid package id/);
    expect(backupVersionDir(root, 'hello', '1.0.0')).toBe(path.join(root, 'backups', 'hello', '1.0.0'));
    expect(existsSync(path.join(root, 'backups'))).toBe(false);
  });

  it('refuses to back up a missing bundle', () => {
    expect(() =>
      backupApp({ root, id: 'hello', version: '1.0.0', appPath: path.join(appsDir, 'Gone.app') }),
    ).toThrow(/cannot back up hello/);
  });
});

describe('listBackups / pruneBackups', () => {
  it('lists versions newest first and prunes the rest', () => {
    for (const version of ['1.0.0', '2.0.0', '1.5.0']) {
      const app = makeApp('Hello ' + version + '.app', version);
      backupApp({ root, id: 'hello', version, appPath: app });
    }
    const listed = listBackups(root, 'hello');
    expect(listed.map((entry) => entry.version)).toEqual(['2.0.0', '1.5.0', '1.0.0']);

    const removed = pruneBackups(root, 'hello', ['2.0.0']);
    expect(removed).toHaveLength(2);
    expect(listBackups(root, 'hello').map((entry) => entry.version)).toEqual(['2.0.0']);
  });
});

describe('restoreBackup', () => {
  it('replaces the target bundle with the backup contents', () => {
    const app = makeApp('Hello.app', 'old');
    const entry = backupApp({ root, id: 'hello', version: '1.0.0', appPath: app });
    writeFileSync(path.join(app, 'Contents', 'MacOS', 'marker.txt'), 'new');
    restoreBackup(entry, app);
    expect(readFileSync(path.join(app, 'Contents', 'MacOS', 'marker.txt'), 'utf8')).toBe('old');
  });
});

describe('planBackupPrune', () => {
  it('keeps the installed version and drops obsolete or orphaned backups', () => {
    const current = makeApp('Hello Current.app', 'current');
    backupApp({ root, id: 'hello', version: '2.0.0', appPath: current });
    const old = makeApp('Hello Old.app', 'old');
    backupApp({ root, id: 'hello', version: '1.0.0', appPath: old });
    const orphan = makeApp('Gone.app', 'gone');
    backupApp({ root, id: 'gone', version: '3.0.0', appPath: orphan });

    const plan = planBackupPrune(root, { hello: record('2.0.0', current) });
    expect(plan.removed).toContain(path.join(root, 'backups', 'hello', '1.0.0'));
    // An orphaned package is planned as its whole directory, not one version.
    expect(plan.removed).toContain(path.join(root, 'backups', 'gone'));
    expect(plan.removed).not.toContain(path.join(root, 'backups', 'gone', '3.0.0'));
    expect(plan.removed).not.toContain(path.join(root, 'backups', 'hello', '2.0.0'));
    expect(plan.bytes).toBeGreaterThan(0);
  });
});

describe('pathSize', () => {
  it('sums file bytes recursively and treats missing paths as zero', () => {
    const app = makeApp('Hello.app', '12345');
    expect(pathSize(app)).toBe(5);
    expect(pathSize(path.join(appsDir, 'Missing.app'))).toBe(0);
    expect(existsSync(app)).toBe(true);
  });

  it('does not follow symbolic links', () => {
    const app = makeApp('Hello.app', '12345');
    const link = path.join(appsDir, 'Link.app');
    symlinkSync(app, link);
    expect(pathSize(link)).toBe(0);

    // A link inside a measured tree counts as 0 and is not followed, so the
    // target bytes are never counted twice.
    const holder = path.join(appsDir, 'holder');
    mkdirSync(holder);
    symlinkSync(app, path.join(holder, 'link'));
    expect(pathSize(holder)).toBe(0);
  });
});
