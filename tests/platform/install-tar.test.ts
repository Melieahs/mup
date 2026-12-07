/**
 * t40: tar artifacts install end to end. The fixture tar.gz is built on the
 * fly from the existing Hello.app bundle so the archive stays small and
 * offline; BSD tar -xf auto-detects the gzip layer.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCmd } from '../../src/platform/exec.js';
import { installPackage } from '../../src/platform/install.js';
import { unpackTar } from '../../src/platform/tar.js';
import { unpackArtifact } from '../../src/platform/unpack.js';
import { MupError } from '../../src/core/errors.js';
import { getInstalled, loadState } from '../../src/core/state.js';
import { FIXTURES, manifestFor, sandbox, sha256File } from './helpers.js';
import type { Sandbox } from './helpers.js';
import type { Artifact } from '../../src/types.js';

const boxes: Sandbox[] = [];
const scratchDirs: string[] = [];

function makeBox(): Sandbox {
  const box = sandbox();
  boxes.push(box);
  return box;
}

afterEach(() => {
  for (const box of boxes.splice(0)) box.cleanup();
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mup-tar-'));
  scratchDirs.push(dir);
  return dir;
}

/** Build a tar.gz containing exactly one .app from the Hello.app fixture. */
function buildTarGz(dir: string, innerName = 'Hello.app'): string {
  const staging = path.join(dir, 'stage');
  cpSync(path.join(FIXTURES, 'Hello.app'), path.join(staging, innerName), { recursive: true });
  const archive = path.join(dir, innerName.replace('.app', '') + '-1.0.0.tar.gz');
  const res = runCmd('tar', ['-czf', archive, '-C', staging, innerName], { timeoutMs: 30_000 });
  if (!res.ok) throw new Error('tar -czf failed: ' + (res.stderr || res.errorMessage));
  return archive;
}

function tarArtifact(archive: string, sha?: string): Artifact {
  return {
    type: 'app',
    format: 'tar',
    url: 'file://' + archive,
    ...(sha !== undefined ? { sha256: sha } : {}),
    bundleName: 'Hello.app',
    install: { scope: 'user', dir: '~/Applications' },
  };
}

function codeOf(err: unknown): number {
  return err instanceof MupError ? err.code : -1;
}

describe('unpackTar (t40)', () => {
  it('unpacks a gzip tar and finds the single .app', () => {
    const dir = scratch();
    const archive = buildTarGz(dir);
    const workDir = path.join(dir, 'work');
    const app = unpackTar(archive, workDir);
    expect(path.basename(app)).toBe('Hello.app');
    expect(existsSync(path.join(app, 'Contents', 'Info.plist'))).toBe(true);
  });

  it('fails with VERIFY when the tar has no .app', () => {
    const dir = scratch();
    const staging = path.join(dir, 'stage');
    mkdirSync(staging, { recursive: true });
    writeFileSync(path.join(staging, 'readme.txt'), 'no app here');
    const archive = path.join(dir, 'plain.tar');
    const res = runCmd('tar', ['-cf', archive, '-C', staging, 'readme.txt'], { timeoutMs: 30_000 });
    expect(res.ok).toBe(true);
    const err = (() => {
      try {
        unpackTar(archive, path.join(dir, 'work'));
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(MupError);
    expect(codeOf(err)).toBe(4);
  });

  it('routes format tar through unpackArtifact', () => {
    const dir = scratch();
    const archive = buildTarGz(dir);
    const app = unpackArtifact(tarArtifact(archive), archive, path.join(dir, 'work')).appPath;
    expect(path.basename(app)).toBe('Hello.app');
  });
});

describe('installPackage (tar, t40)', () => {
  it('installs a tar.gz app into install.dir and records metadata', async () => {
    const box = makeBox();
    const dir = scratch();
    const archive = buildTarGz(dir);
    const sha = sha256File(archive);
    const artifact = tarArtifact(archive, sha);
    const outcome = await installPackage({
      id: 'hello',
      version: '1.0.0',
      source: 'local',
      manifest: manifestFor('1.0.0', [artifact]),
      artifact,
      artifactIndex: 0,
      targetDir: box.installDir,
      targetPath: box.target('Hello'),
      root: box.root,
    });
    expect(existsSync(box.target('Hello'))).toBe(true);
    expect(outcome.bundleId).toBe('com.example.hello');
    expect(getInstalled(loadState(box.root), 'hello')?.version).toBe('1.0.0');
    // A successful install cleans the cache like the zip/dmg flows do.
    const cacheDir = path.join(box.root, 'cache');
    expect(existsSync(cacheDir) ? readdirSync(cacheDir) : []).toEqual([]);
  });

  it('fails with UNSUPPORTED (7) for pkg artifacts and still allows tar', async () => {
    const box = makeBox();
    const pkg: Artifact = {
      type: 'app',
      format: 'pkg',
      url: 'https://example.com/hello.pkg',
      install: { scope: 'user', dir: '~/Applications' },
    };
    const err = await installPackage({
      id: 'hello',
      version: '1.0.0',
      source: 'local',
      manifest: manifestFor('1.0.0', [pkg]),
      artifact: pkg,
      artifactIndex: 0,
      targetDir: box.installDir,
      targetPath: box.target('Hello'),
      root: box.root,
    }).catch((e: unknown) => e);
    expect(codeOf(err)).toBe(7);
  });
});
