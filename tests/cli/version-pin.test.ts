import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliSandbox, makeNativeRepo, runMup, type CliSandbox, type NativeRepo } from './helpers.js';

interface ArchiveFixture {
  repo: NativeRepo;
  base: string;
  source: string;
  archiveDir: string;
  /** Write archive manifests (copies of the source manifest) and the index. */
  publish(versions: string[]): void;
  /** Write only the index (no manifests); enough for "version not available". */
  writeIndex(versions: string[]): void;
  cleanup(): void;
}

function archiveFixture(version = '2.0.0'): ArchiveFixture {
  const repo = makeNativeRepo({ id: 'hello-cli', version });
  const base = mkdtempSync(path.join(tmpdir(), 'mup-cli-archive-'));
  const source = path.join(base, 'source');
  const archiveDir = path.join(base, 'archive');
  cpSync(repo.sourcePath, source, { recursive: true });
  mkdirSync(path.join(archiveDir, 'manifests', 'hello-cli'), { recursive: true });
  const template = JSON.parse(
    readFileSync(path.join(source, 'manifests', 'hello-cli.json'), 'utf8'),
  ) as Record<string, unknown>;
  // The copied manifest must point at the artifact inside the new source root.
  const artifacts = template.artifacts as Array<Record<string, unknown>>;
  const relativeArtifact = path.relative(repo.sourcePath, repo.artifactPath);
  artifacts[0]!.url = pathToFileURL(path.join(source, relativeArtifact)).href;
  writeFileSync(
    path.join(source, 'manifests', 'hello-cli.json'),
    JSON.stringify(template, null, 2) + String.fromCharCode(10),
  );
  const writeIndex = (versions: string[]): void => {
    writeFileSync(
      path.join(archiveDir, 'index.json'),
      JSON.stringify({ schemaVersion: 1, packages: [{ id: 'hello-cli', versions }] }, null, 2) + String.fromCharCode(10),
    );
  };
  return {
    repo,
    base,
    source,
    archiveDir,
    publish: (versions) => {
      for (const v of versions) {
        writeFileSync(
          path.join(archiveDir, 'manifests', 'hello-cli', v + '.json'),
          JSON.stringify({ ...template, version: v }, null, 2) + String.fromCharCode(10),
        );
      }
      writeIndex(versions);
    },
    writeIndex,
    cleanup: () => {
      repo.cleanup();
      rmSync(base, { recursive: true, force: true });
    },
  };
}

let sb: CliSandbox;
let fx: ArchiveFixture;

function run(args: string[], input?: string) {
  return runMup(args, input === undefined ? { env: sb.env } : { env: sb.env, input });
}

interface RecordShape {
  version: string;
  hold?: boolean;
  requestedVersion?: string;
  path: string;
}

function installed(): Record<string, RecordShape> {
  const file = path.join(sb.root, 'state', 'installed.json');
  const state = JSON.parse(readFileSync(file, 'utf8')) as { packages: Record<string, RecordShape> };
  return state.packages;
}

beforeEach(() => {
  sb = cliSandbox();
  fx = archiveFixture('2.0.0');
  fx.publish(['1.0.0', '1.5.0']);
  expect(run(['repo', 'add', 'local', '--path', fx.source]).status).toBe(0);
  expect(run(['update']).status).toBe(0);
});

afterEach(() => {
  fx.cleanup();
  sb.cleanup();
});

describe('install pkg@version', () => {
  it('installs the current version and records the pin', () => {
    const result = run(['install', 'hello-cli@2.0.0', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Setting up hello-cli (2.0.0)');
    const record = installed()['hello-cli'];
    expect(record?.version).toBe('2.0.0');
    expect(record?.hold).toBe(true);
    expect(record?.requestedVersion).toBe('2.0.0');

    const again = run(['install', 'hello-cli@2.0.0', '-y']);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('已 pin 到 2.0.0');
  }, 30_000);

  it('treats @latest as no version and does not pin', () => {
    const result = run(['install', 'hello-cli@latest', '-y']);
    expect(result.status).toBe(0);
    const record = installed()['hello-cli'];
    expect(record?.version).toBe('2.0.0');
    expect(record?.hold).toBeUndefined();
    expect(record?.requestedVersion).toBeUndefined();
  }, 30_000);

  it('installs an archived version, caches it and reinstalls from the cache', () => {
    const first = run(['install', 'hello-cli@1.0.0', '-y']);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('Setting up hello-cli (1.0.0)');
    const record = installed()['hello-cli'];
    expect(record?.version).toBe('1.0.0');
    expect(record?.hold).toBe(true);
    expect(record?.requestedVersion).toBe('1.0.0');

    const repoDir = path.join(sb.root, 'repos', 'local');
    expect(existsSync(path.join(repoDir, 'archive-index.json'))).toBe(true);
    expect(existsSync(path.join(repoDir, 'archive', 'manifests', 'hello-cli', '1.0.0.json'))).toBe(true);

    // The cache is enough: the published archive can disappear.
    expect(run(['remove', 'hello-cli', '-y']).status).toBe(0);
    rmSync(fx.archiveDir, { recursive: true, force: true });
    const second = run(['install', 'hello-cli@1.0.0', '-y']);
    expect(second.status).toBe(0);
    expect(installed()['hello-cli']?.version).toBe('1.0.0');
  }, 30_000);

  it('exits 3 and lists the available versions for an unknown version', () => {
    const result = run(['install', 'hello-cli@9.9.9', '-y']);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('package "hello-cli" version 9.9.9 is not available');
    expect(result.stderr).toContain('source "local" has 2.0.0, 1.5.0, 1.0.0');
    expect(result.stderr).toContain('install without @version');
  }, 30_000);

  it('lists at most ten available versions', () => {
    const versions = Array.from({ length: 12 }, (_, i) => '1.' + String(i) + '.0');
    fx.writeIndex(versions);
    const result = run(['install', 'hello-cli@9.9.9', '-y']);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('1.3.0');
    expect(result.stderr).not.toContain('1.2.0');
  }, 30_000);

  it('exits 2 for malformed @version syntax', () => {
    for (const spec of ['hello-cli@', '@hello-cli', 'hello-cli@1@2', 'hello-cli@..']) {
      const result = run(['install', spec, '-y']);
      expect(result.status, spec).toBe(2);
      expect(result.stderr, spec).toContain('invalid package spec');
    }
    expect(run(['upgrade', 'hello-cli@']).status).toBe(2);
  }, 30_000);

  it('warns and only matches the current version when the source has no archive', () => {
    const plain = makeNativeRepo({ id: 'hello-cli', version: '1.0.0' });
    try {
      expect(run(['repo', 'add', 'plain', '--path', plain.sourcePath]).status).toBe(0);
      expect(run(['update']).status).toBe(0);
      const result = run(['install', 'hello-cli@0.9.0', '--repo', 'plain', '-y']);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain('has no version archive');
      expect(result.stderr).toContain('only the current version 1.0.0');
    } finally {
      plain.cleanup();
    }
  }, 30_000);
});

describe('upgrade pkg@version', () => {
  it('upgrades to an archived version and pins it', () => {
    expect(run(['install', 'hello-cli@1.0.0', '-y']).status).toBe(0);
    const result = run(['upgrade', 'hello-cli@1.5.0', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('1.0.0 -> 1.5.0');
    expect(result.stderr).toContain('is pinned at 1.5.0');
    const record = installed()['hello-cli'];
    expect(record?.version).toBe('1.5.0');
    expect(record?.hold).toBe(true);
    expect(record?.requestedVersion).toBe('1.5.0');
  }, 30_000);

  it('exits 3 for a version that does not exist', () => {
    expect(run(['install', 'hello-cli', '-y']).status).toBe(0);
    const result = run(['upgrade', 'hello-cli@9.9.9', '-y']);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('version 9.9.9 is not available');
  }, 30_000);

  it('skips a pinned package and names the pin', () => {
    expect(run(['install', 'hello-cli@1.0.0', '-y']).status).toBe(0);
    const result = run(['upgrade', '-y']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('pinned at 1.0.0');
    expect(installed()['hello-cli']?.version).toBe('1.0.0');
  }, 30_000);
});

describe('pinned packages in list and show', () => {
  it('shows pinned in list and list --upgradable', () => {
    expect(run(['install', 'hello-cli@1.0.0', '-y']).status).toBe(0);

    const list = run(['list']);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain('pinned');
    expect(list.stderr).toContain('is pinned at 1.0.0');

    const upgradable = run(['list', '--upgradable', '--json']);
    expect(upgradable.status).toBe(0);
    const json = upgradable.json as { data: { packages: Array<Record<string, unknown>> } };
    expect(json.data.packages[0]).toMatchObject({
      id: 'hello-cli',
      installed: '1.0.0',
      available: '2.0.0',
      status: 'pinned',
    });
  }, 30_000);

  it('shows the installed version and the pin', () => {
    expect(run(['install', 'hello-cli@1.0.0', '-y']).status).toBe(0);
    const show = run(['show', 'hello-cli']);
    expect(show.status).toBe(0);
    expect(show.stdout).toContain('Version: 1.0.0');
    expect(show.stdout).toContain('Installed: 1.0.0');
    expect(show.stdout).toContain('Pinned: at 1.0.0');
  }, 30_000);
});
