import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquireLock } from '../../src/core/lock.js';
import { cliSandbox, makeNativeRepo, runMup } from './helpers.js';
import type { CliSandbox, NativeRepo } from './helpers.js';

let sb: CliSandbox;
let repo: NativeRepo;

beforeEach(() => {
  sb = cliSandbox();
  repo = makeNativeRepo();
  const added = runMup(['repo', 'add', 'local', '--path', repo.sourcePath], { env: sb.env });
  if (added.status !== 0) throw new Error('fixture repo setup failed: ' + added.stderr);
  const updated = runMup(['update'], { env: sb.env });
  if (updated.status !== 0) throw new Error('fixture update failed: ' + updated.stderr);
});

afterEach(() => {
  repo.cleanup();
  sb.cleanup();
});

function run(args: string[], input?: string) {
  return runMup(args, { env: sb.env, input });
}

function appPath(): string {
  return path.join(sb.installDir, 'Hello.app');
}

describe('install', () => {
  it('installs from a native repository and records state', () => {
    const result = run(['install', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Setting up hello-cli (1.0.0)');
    expect(result.stdout).toContain('1 installed, 0 upgraded, 0 removed.');
    expect(existsSync(appPath())).toBe(true);
    expect(existsSync(path.join(sb.root, 'state', 'installed.json'))).toBe(true);

    const list = run(['list']);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain('hello-cli');
    expect(list.stdout).toContain('1.0.0');
    expect(list.stdout).toContain('installed');

    const show = run(['show', 'hello-cli']);
    expect(show.status).toBe(0);
    expect(show.stdout).toContain('Installed: 1.0.0');
  }, 30_000);

  it('reports already installed packages without reinstalling', () => {
    expect(run(['install', 'hello-cli', '-y']).status).toBe(0);
    const again = run(['install', 'hello-cli', '-y']);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('已安装');
  }, 30_000);

  it('performs a dry run without touching the disk', () => {
    const result = run(['install', 'hello-cli', '--dry-run', '--json']);
    expect(result.status).toBe(0);
    expect(result.json).toBeTypeOf('object');
    const payload = result.json as Record<string, unknown>;
    expect(payload.ok).toBe(true);
    const data = payload.data as Record<string, unknown>;
    expect(data.dryRun).toBe(true);
    expect(existsSync(appPath())).toBe(false);
    expect(existsSync(path.join(sb.root, 'state', 'installed.json'))).toBe(false);
  }, 30_000);

  it('emits a JSON envelope on success', () => {
    const result = run(['install', 'hello-cli', '--json']);
    expect(result.status).toBe(0);
    const payload = result.json as Record<string, unknown>;
    expect(payload.command).toBe('install');
    const data = payload.data as Record<string, unknown>;
    expect(JSON.stringify(data)).toContain('hello-cli');
  }, 30_000);

  it('exits 7 for pkg artifacts', () => {
    const pkgRepo = makeNativeRepo({ id: 'pkg-app', artifactType: 'pkg' });
    try {
      runMup(['repo', 'add', 'pkg', '--path', pkgRepo.sourcePath], { env: sb.env });
      runMup(['update'], { env: sb.env });
      const result = run(['install', 'pkg-app', '-y']);
      expect(result.status).toBe(7);
      expect(result.stderr).toContain('pkg');
    } finally {
      pkgRepo.cleanup();
    }
  }, 30_000);

  it('exits 3 for an unknown repository', () => {
    const result = run(['install', 'hello-cli', '--repo', 'nope', '-y']);
    expect(result.status).toBe(3);
  }, 30_000);

  it('exits 6 when another process holds the lock', () => {
    const lock = acquireLock('test', sb.root);
    try {
      const blocked = run(['install', 'hello-cli', '-y']);
      expect(blocked.status).toBe(6);
      expect(blocked.stderr).toContain('another mup instance');
      expect(existsSync(appPath())).toBe(false);
    } finally {
      lock.release();
    }
    expect(run(['install', 'hello-cli', '-y']).status).toBe(0);
  }, 30_000);
});

describe('remove', () => {
  beforeEach(() => {
    const result = run(['install', 'hello-cli', '-y']);
    if (result.status !== 0) throw new Error('install setup failed: ' + result.stderr);
  });

  it('removes the app and the state record', () => {
    const result = run(['remove', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Removing hello-cli (1.0.0)');
    expect(result.stdout).toContain('1 removed, 0 upgraded, 0 installed.');
    expect(existsSync(appPath())).toBe(false);
    const list = run(['list']);
    expect(list.stdout).not.toContain('hello-cli');
    expect(run(['remove', 'hello-cli', '-y']).status).toBe(3);
  }, 30_000);

  it('keeps the app when the confirmation is declined by EOF', () => {
    const result = run(['remove', 'hello-cli'], '');
    expect(result.status).toBe(5);
    expect(existsSync(appPath())).toBe(true);
  }, 30_000);

  it('performs a dry run without deleting anything', () => {
    const result = run(['remove', 'hello-cli', '--dry-run', '--json']);
    expect(result.status).toBe(0);
    const payload = result.json as Record<string, unknown>;
    const data = payload.data as Record<string, unknown>;
    expect(data.dryRun).toBe(true);
    expect(existsSync(appPath())).toBe(true);
  }, 30_000);
});
