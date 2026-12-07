import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquireLock } from '../../src/core/lock.js';
import {
  cliSandbox,
  makeNativeRepo,
  runMup,
  type CliSandbox,
  type NativeRepo,
} from './helpers.js';

let sb: CliSandbox;
let repo: NativeRepo;

function run(args: string[], input?: string) {
  return runMup(args, input === undefined ? { env: sb.env } : { env: sb.env, input });
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

beforeEach(() => {
  sb = cliSandbox();
  repo = makeNativeRepo({ id: 'hello-cli', version: '1.0.0' });
  const added = run(['repo', 'add', 'local', '--path', repo.sourcePath]);
  expect(added.status).toBe(0);
});

afterEach(() => {
  repo.cleanup();
  sb.cleanup();
});

describe('clean', () => {
  beforeEach(() => {
    writeFile(path.join(sb.root, 'cache', 'alpha-1.0.0.zip'), '0123456789');
    writeFile(path.join(sb.root, 'cache', 'beta-2.0.0.dmg'), '01234567890123456789');
  });

  it('reports the freed space and removes every cache entry', () => {
    const result = run(['clean', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Freed');
    expect(result.stdout).toContain('2 file(s)');
    expect(existsSync(path.join(sb.root, 'cache'))).toBe(true);
    expect(readdirSync(path.join(sb.root, 'cache'))).toEqual([]);
  });

  it('does nothing on a dry run', () => {
    const result = run(['clean', '--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Would free');
    expect(result.stdout).toContain('Dry run: nothing was changed.');
    expect(readdirSync(path.join(sb.root, 'cache')).sort()).toEqual(['alpha-1.0.0.zip', 'beta-2.0.0.dmg']);
  });

  it('takes the lock before scanning and deleting', () => {
    const lock = acquireLock('test', sb.root);
    try {
      const blocked = run(['clean', '-y']);
      expect(blocked.status).toBe(6);
      expect(readdirSync(path.join(sb.root, 'cache'))).toHaveLength(2);
    } finally {
      lock.release();
    }
    expect(run(['clean', '-y']).status).toBe(0);
    expect(readdirSync(path.join(sb.root, 'cache'))).toEqual([]);
  });

  it('aborts with 5 on EOF and keeps the cache', () => {
    const result = run(['clean'], '');
    expect(result.status).toBe(5);
    expect(readdirSync(path.join(sb.root, 'cache'))).toHaveLength(2);
  });

  it('says nothing to clean for an empty cache', () => {
    rmSync(path.join(sb.root, 'cache'), { recursive: true, force: true });
    const result = run(['clean', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Nothing to clean.');
    expect(existsSync(path.join(sb.root, 'cache'))).toBe(false);
  });
});

describe('autoremove', () => {
  beforeEach(() => {
    const installed = run(['install', 'hello-cli', '-y']);
    expect(installed.status).toBe(0);
    writeFile(path.join(sb.root, 'backups', 'hello-cli', '0.9.0', 'Hello.app', 'Contents', 'old.txt'), 'old');
    writeFile(path.join(sb.root, 'backups', 'hello-cli', '1.0.0', 'Hello.app', 'Contents', 'keep.txt'), 'keep');
    writeFile(path.join(sb.root, 'cache', 'hello-cli-1.0.0.zip'), 'keep');
    writeFile(path.join(sb.root, 'cache', 'hello-cli-0.9.0.zip'), 'orphan');
    writeFile(path.join(sb.root, 'cache', 'other-2.0.0.dmg'), 'orphan');
  });

  it('removes obsolete backups and orphaned cache files only', () => {
    const result = run(['autoremove', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Freed');
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '1.0.0'))).toBe(true);
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '0.9.0'))).toBe(false);
    expect(readdirSync(path.join(sb.root, 'cache')).sort()).toEqual(['hello-cli-1.0.0.zip']);
  });

  it('removes the whole backup tree of a package that is no longer installed', () => {
    writeFile(path.join(sb.root, 'backups', 'ghost', '3.0.0', 'Ghost.app', 'Contents', 'x.txt'), 'x');
    writeFile(path.join(sb.root, 'backups', 'ghost', '2.5.0', 'Ghost 2.app', 'Contents', 'y.txt'), 'y');
    const result = run(['autoremove', '-y']);
    expect(result.status).toBe(0);
    expect(existsSync(path.join(sb.root, 'backups', 'ghost'))).toBe(false);
    // The installed package keeps the backup of its current version.
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '1.0.0'))).toBe(true);
  });

  it('reports the plan on a dry run without deleting', () => {
    const result = run(['autoremove', '--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Would free');
    expect(result.stdout).toContain('0.9.0');
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '0.9.0'))).toBe(true);
    expect(existsSync(path.join(sb.root, 'cache', 'other-2.0.0.dmg'))).toBe(true);
  });

  it('takes the lock before deleting', () => {
    const lock = acquireLock('test', sb.root);
    try {
      const blocked = run(['autoremove', '-y']);
      expect(blocked.status).toBe(6);
      expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '0.9.0'))).toBe(true);
    } finally {
      lock.release();
    }
    expect(run(['autoremove', '-y']).status).toBe(0);
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '0.9.0'))).toBe(false);
  });

  it('is idempotent', () => {
    expect(run(['autoremove', '-y']).status).toBe(0);
    const second = run(['autoremove', '-y']);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('Nothing to remove.');
  });

  it('aborts with 5 on EOF', () => {
    const result = run(['autoremove'], '');
    expect(result.status).toBe(5);
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '1.0.0'))).toBe(true);
  });
});
