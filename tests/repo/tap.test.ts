/**
 * GitHub Cask tap support (src/repo/tap.ts).
 *
 * Conversion never touches the network here: syncTapRepo has a fetchTarball
 * seam, so the whole download -> unpack -> convert -> write path runs against a
 * tarball built from a local fixture.
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadManifest } from '../../src/core/manifest.js';
import {
  convertTapDirectory,
  deriveTapName,
  githubRepoRef,
  syncTapRepo,
  tapShorthand,
  tapUrl,
} from '../../src/repo/tap.js';

const NOW = '2026-12-07T00:00:00Z';
const HOME = '/tmp/mup-tap-home';

const DESKFLOW = `
cask "deskflow" do
  arch arm: "arm64", intel: "x86_64"

  version "1.27.0"
  sha256 arm:   "1111111111111111111111111111111111111111111111111111111111111111",
         intel: "8aca3c77a1b16b9a3d6b8a380e5e38a0e6abf6d241bb32dcf3cf8b67abbff5d8"

  url "https://github.com/deskflow/deskflow/releases/download/v#{version}/deskflow-#{version}-macos-#{arch}.dmg"
  name "Deskflow"
  desc "Mouse and keyboard sharing utility"
  homepage "https://deskflow.org/"
  app "Deskflow.app"
end
`;

let work: string;

beforeEach(() => {
  work = mkdtempSync(path.join(os.tmpdir(), 'mup-tap-test-'));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

function writeCasks(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content, 'utf8');
  }
}

function buildTarball(): string {
  const source = path.join(work, 'tapmain');
  writeCasks(source, { 'Casks/d/deskflow.rb': DESKFLOW });
  const archive = path.join(work, 'tap.tar.gz');
  const result = spawnSync('tar', ['-czf', archive, '-C', work, 'tapmain']);
  expect(result.status).toBe(0);
  return archive;
}

describe('tap URL helpers', () => {
  it('expands the owner/tap shorthand to the conventional homebrew- repository', () => {
    const ref = tapShorthand('deskflow/tap');
    expect(ref).toEqual({ owner: 'deskflow', repo: 'tap' });
    expect(tapUrl(ref!)).toBe('https://github.com/deskflow/homebrew-tap');
    expect(deriveTapName(ref!, tapUrl(ref!))).toBe('deskflow-tap');
  });

  it('recognises a GitHub tap URL but not a raw file URL', () => {
    expect(githubRepoRef('https://github.com/deskflow/homebrew-tap')).toEqual({
      owner: 'deskflow',
      repo: 'homebrew-tap',
    });
    expect(githubRepoRef('https://github.com/deskflow/homebrew-tap.git')).toEqual({
      owner: 'deskflow',
      repo: 'homebrew-tap',
    });
    expect(githubRepoRef('https://example.com/repo')).toBeUndefined();
    expect(githubRepoRef('https://github.com/owner/repo/raw/main/Casks/x.rb')).toBeUndefined();
  });
});

describe('convertTapDirectory', () => {
  it('converts every Casks/**/*.rb file into a validated manifest', () => {
    const casks = path.join(work, 'Casks');
    writeCasks(work, { 'Casks/d/deskflow.rb': DESKFLOW });
    const result = convertTapDirectory(casks, { arch: 'x86_64', macos: 26, now: NOW, home: HOME });
    expect(result.skipped).toEqual([]);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].id).toBe('deskflow');
    expect(result.entries[0].version).toBe('1.27.0');
    const manifest = result.manifests.get('deskflow');
    expect(manifest?.artifacts[0].url).toContain('macos-x86_64.dmg');
    expect(manifest?.artifacts[0].sha256).toContain('8aca3c77');

    const file = path.join(work, 'deskflow.json');
    writeFileSync(file, JSON.stringify(manifest), 'utf8');
    expect(() => loadManifest(file, { home: HOME })).not.toThrow();
  });
});

describe('syncTapRepo', () => {
  it('unpacks the tarball and writes the native repository layout', async () => {
    const archive = buildTarball();
    const root = path.join(work, 'root');
    const result = await syncTapRepo(root, {
      name: 'deskflow-tap',
      kind: 'tap',
      path: 'https://github.com/deskflow/homebrew-tap',
      priority: 100,
    }, {
      home: HOME,
      hostArch: 'x86_64',
      osVersion: '26.7.3',
      fetchTarball: async (_url, dest) => {
        copyFileSync(archive, dest);
      },
    });

    expect(result.meta.state).toBe('ok');
    expect(result.meta.kind).toBe('tap');
    expect(result.packages).toBe(1);
    expect(existsSync(path.join(root, 'repos/deskflow-tap/index.json'))).toBe(true);
    expect(existsSync(path.join(root, 'repos/deskflow-tap/manifests/deskflow.json'))).toBe(true);
    const meta = JSON.parse(readFileSync(path.join(root, 'repos/deskflow-tap/repo.json'), 'utf8'));
    expect(meta.state).toBe('ok');
    expect(meta.kind).toBe('tap');
    const index = JSON.parse(readFileSync(path.join(root, 'repos/deskflow-tap/index.json'), 'utf8'));
    expect(index.packages[0].id).toBe('deskflow');
  });

  it('records an error and keeps the previous copy when the tap cannot be fetched', async () => {
    const archive = buildTarball();
    const root = path.join(work, 'root');
    const repo = {
      name: 'deskflow-tap',
      kind: 'tap' as const,
      path: 'https://github.com/deskflow/homebrew-tap',
      priority: 100,
    };
    await syncTapRepo(root, repo, {
      home: HOME,
      hostArch: 'x86_64',
      osVersion: '26.7.3',
      fetchTarball: async (_url, dest) => copyFileSync(archive, dest),
    });
    const before = readFileSync(path.join(root, 'repos/deskflow-tap/index.json'), 'utf8');

    const failed = await syncTapRepo(root, repo, {
      home: HOME,
      hostArch: 'x86_64',
      osVersion: '26.7.3',
      fetchTarball: async () => {
        throw new Error('network down');
      },
    });
    expect(failed.meta.state).toBe('error');
    expect(failed.meta.error).toContain('network down');
    expect(readFileSync(path.join(root, 'repos/deskflow-tap/index.json'), 'utf8')).toBe(before);
    expect(existsSync(path.join(root, 'repos/deskflow-tap/manifests/deskflow.json'))).toBe(true);
  });
});
