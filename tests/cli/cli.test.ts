import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_REPO, cliSandbox, makeNativeRepo, runMup } from './helpers.js';
import type { CliSandbox, NativeRepo } from './helpers.js';

/** Version comes from package.json so a release bump does not break tests. */
const PKG_VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

// These tests spawn the CLI several times each; the 5s default is too tight on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

let sb: CliSandbox;
let repos: NativeRepo[];

beforeEach(() => {
  sb = cliSandbox();
  repos = [];
});

afterEach(() => {
  for (const repo of repos) repo.cleanup();
  sb.cleanup();
});

function run(args: string[], input?: string) {
  return runMup(args, { env: sb.env, input });
}

function jsonOf(result: ReturnType<typeof run>): Record<string, unknown> {
  expect(result.json).toBeTypeOf('object');
  return result.json as Record<string, unknown>;
}

describe('version and help', () => {
  it('prints mup, node and root versions without creating the data dir', () => {
    const result = run(['version']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('mup ' + PKG_VERSION);
    expect(result.stdout).toContain('root ' + sb.root);
    expect(existsSync(sb.root)).toBe(false);
  });

  it('emits a JSON envelope for version', () => {
    const result = run(['--json', 'version']);
    expect(result.status).toBe(0);
    const payload = jsonOf(result);
    expect(payload.ok).toBe(true);
    expect(payload.command).toBe('version');
    const data = payload.data as Record<string, unknown>;
    expect(data.mupVersion).toBe(PKG_VERSION);
    expect(data.dataDir).toBe(sb.root);
    expect(String(data.nodeVersion)).not.toMatch(/^v/);
  });

  it('shows the command table including repo and purge', () => {
    const result = run(['help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('repo');
    expect(result.stdout).toContain('install');
    expect(result.stdout).toContain('purge');
    expect(result.stdout).toContain('doctor');
    expect(existsSync(sb.root)).toBe(false);
  });

  it('shows per-command help', () => {
    const result = run(['help', 'install']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('--repo');
    expect(result.stdout).toContain('--dry-run');
  });

  it('rejects unknown help targets', () => {
    expect(run(['help', 'bogus']).status).toBe(2);
    expect(run(['help', 'install', 'remove']).status).toBe(2);
  });
});

describe('usage errors', () => {
  it('exits 2 for unknown commands', () => {
    const result = run(['frobnicate']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('未知命令');
  });

  it('exits 2 for unknown flags', () => {
    const result = run(['list', '--bogus']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('未知选项');
  });

  it('exits 2 without a command', () => {
    expect(run([]).status).toBe(2);
  });

  it('exits 2 when install gets no package', () => {
    const result = run(['install']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('需要');
  });

  it('accepts list --upgradable since P1 (empty index)', () => {
    const result = run(['list', '--upgradable']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('No packages are upgradable');
  });

  it('reports commands outside P0/P1 with exit 7', () => {
    const result = run(['converter']);
    expect(result.status).toBe(7);
    expect(result.stderr).toContain('未实现');
  });
});

describe('read-only commands in an empty environment', () => {
  it('does not create the data dir', () => {
    for (const args of [['repo', 'list'], ['search', 'x'], ['list']]) {
      const result = run(args);
      expect(result.status).toBe(0);
      expect(existsSync(sb.root)).toBe(false);
    }
    expect(run(['search', 'x']).stdout).toContain('Package index is empty');
    expect(run(['list']).stdout).toContain('No packages installed');
  });
});

describe('repositories', () => {
  it('adds a local repository and indexes it', () => {
    const add = run(['repo', 'add', 'local', '--path', FIXTURE_REPO]);
    expect(add.status).toBe(0);
    expect(add.stdout).toContain('Added repository local');
    expect(add.stderr).toContain('mup update');

    const listed = run(['--json', 'repo', 'list']);
    expect(listed.status).toBe(0);
    const payload = jsonOf(listed);
    const repositories = payload.data as Record<string, unknown>;
    expect(Array.isArray(repositories.repositories)).toBe(true);
    const first = (repositories.repositories as Record<string, unknown>[])[0];
    expect(first.name).toBe('local');
    expect(first.priority).toBe(100);
    expect(first.state).toBe('ok');

    const update = run(['update']);
    expect(update.status).toBe(0);
    expect(update.stdout).toContain('Hit:1 local');
    expect(update.stdout).toContain('2 packages indexed');

    const search = run(['search', 'hello']);
    expect(search.status).toBe(0);
    expect(search.stdout).toContain('hello-zip - Hello Zip (1.0.0)');
    expect(search.stdout).toContain('fixture-hello - Fixture Hello (2.1.0)');

    const searchJson = run(['--json', 'search', 'fixture']);
    expect(searchJson.status).toBe(0);
    const searchPayload = jsonOf(searchJson);
    expect(JSON.stringify(searchPayload.data)).toContain('fixture-hello');

    const show = run(['show', 'hello-zip']);
    expect(show.status).toBe(0);
    expect(show.stdout).toContain('Package: hello-zip');
    expect(show.stdout).toContain('Installed: not installed');
    expect(show.stdout).toContain('Signature:');

    const showJson = run(['--json', 'show', 'hello-zip']);
    expect(showJson.status).toBe(0);
    const showPayload = jsonOf(showJson);
    expect((showPayload.data as Record<string, unknown>).source).toBe('local');
  });

  it('numbers Hit lines across repositories', () => {
    const second = makeNativeRepo();
    repos.push(second);
    expect(run(['repo', 'add', 'local', '--path', FIXTURE_REPO]).status).toBe(0);
    expect(run(['repo', 'add', 'second', '--path', second.sourcePath]).status).toBe(0);
    const update = run(['update']);
    expect(update.status).toBe(0);
    expect(update.stdout).toContain('Hit:1 local ');
    expect(update.stdout).toContain('Hit:2 second ');
  });

  it('rejects duplicate repositories with exit 1', () => {
    expect(run(['repo', 'add', 'local', '--path', FIXTURE_REPO]).status).toBe(0);
    const again = run(['repo', 'add', 'local', '--path', FIXTURE_REPO]);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('already exists');
  });

  it('rejects relative paths with exit 2', () => {
    expect(run(['repo', 'add', 'local', '--path', 'relative/dir']).status).toBe(2);
  });

  it('rejects an invalid repository source with exit 1 and leaves no config', () => {
    const result = run(['repo', 'add', 'broken', '--path', path.join(sb.home, 'missing')]);
    expect(result.status).toBe(1);
    expect(existsSync(path.join(sb.root, 'config.json'))).toBe(false);
  });

  it('removes a repository and reports missing ones with exit 3', () => {
    run(['repo', 'add', 'local', '--path', FIXTURE_REPO]);
    const removed = run(['repo', 'remove', 'local']);
    expect(removed.status).toBe(0);
    expect(removed.stdout).toContain('Removed repository local');
    expect(run(['repo', 'remove', 'local']).status).toBe(3);
  });

  it('rejects repo without a subcommand', () => {
    const result = run(['repo']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('子命令');
  });
});

describe('error envelopes', () => {
  it('emits a JSON failure envelope with the exit code', () => {
    const result = run(['--json', 'show', 'nope']);
    expect(result.status).toBe(3);
    const payload = jsonOf(result);
    expect(payload.ok).toBe(false);
    expect(payload.command).toBe('show');
    const error = payload.error as Record<string, unknown>;
    expect(error.code).toBe(3);
    expect(String(error.message)).toContain('not found');
  });

  it('exits 3 for missing packages and missing index entries', () => {
    expect(run(['install', 'nope']).status).toBe(3);
    expect(run(['remove', 'nope']).status).toBe(3);
    expect(run(['show', 'nope']).status).toBe(3);
  });
});

describe('platform gate and repo list (B17, A54)', () => {
  it('B17: MUP_FORCE_PLATFORM=linux refuses every command with exit 1', () => {
    const result = runMup(['version'], { env: { ...sb.env, MUP_FORCE_PLATFORM: 'linux' } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('macOS only');
    expect(result.stderr).not.toContain('mup: mup:');
  });

  it('B17: MUP_FORCE_PLATFORM=darwin keeps working on macOS', () => {
    const result = runMup(['version'], { env: { ...sb.env, MUP_FORCE_PLATFORM: 'darwin' } });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('mup ' + PKG_VERSION);
  });

  it('A54: repo list shows a type column per source', () => {
    mkdirSync(sb.root, { recursive: true });
    writeFileSync(
      path.join(sb.root, 'config.json'),
      JSON.stringify({
        schemaVersion: 1,
        install: { dir: '~/Applications' },
        repos: [{ name: 'fixture-local', kind: 'native', path: FIXTURE_REPO, priority: 100, enabled: true }],
      }),
    );
    const result = run(['repo', 'list']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('fixture-local');
    expect(result.stdout).toContain('native');
    expect(result.stdout).toContain('never');
  });
});

describe('error prefixes and the empty merged index (F7r, F10/A50)', () => {
  it('F7r: usage errors carry exactly one "mup: " prefix', () => {
    const cases: string[][] = [
      ['help', 'bogus'],
      ['repo', 'add', 'x', '--path', 'relative/dir'],
      ['install', '--bogus'],
      ['repo', 'add', 'n', '--path'],
    ];
    for (const args of cases) {
      const result = run(args);
      expect(result.status).toBe(2);
      expect(result.stderr.startsWith('mup: ')).toBe(true);
      expect(result.stderr).not.toContain('mup: mup:');
    }
  });

  it('F10/A50: update with an empty configuration still writes the merged index', () => {
    const altRoot = path.join(sb.home, 'alt-root');
    const result = runMup(['update'], { env: { ...sb.env, MUP_ROOT: altRoot } });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('No repositories configured.');
    const indexPath = path.join(altRoot, 'index', 'index.json');
    expect(existsSync(indexPath)).toBe(true);
    const payload = JSON.parse(readFileSync(indexPath, 'utf8')) as Record<string, unknown>;
    expect(payload.schemaVersion).toBe(1);
    expect(payload.packages).toEqual({});
    expect(existsSync(sb.root)).toBe(false);
  });
});
