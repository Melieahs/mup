import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { installPackage } from '../../src/platform/install.js';
import { loadState, getInstalled } from '../../src/core/state.js';
import { MupError } from '../../src/core/errors.js';
import type { Artifact } from '../../src/types.js';
import { FIXTURES, manifestFor, sandbox, sha256File, zipArtifact } from './helpers.js';
import type { Sandbox } from './helpers.js';

const ZIP_SHA = sha256File(path.join(FIXTURES, 'hello-1.0.0.zip'));
const boxes: Sandbox[] = [];

function makeBox(): Sandbox {
  const box = sandbox();
  boxes.push(box);
  return box;
}

afterEach(() => {
  for (const box of boxes.splice(0)) box.cleanup();
});

function zipRequest(box: Sandbox, overrides: Record<string, unknown> = {}) {
  const artifact = zipArtifact(ZIP_SHA);
  return {
    id: 'hello',
    version: '1.0.0',
    source: 'local',
    manifest: manifestFor('1.0.0', [artifact]),
    artifact,
    artifactIndex: 0,
    targetDir: box.installDir,
    targetPath: box.target('Hello'),
    root: box.root,
    ...overrides,
  };
}

function codeOf(err: unknown): number {
  return err instanceof MupError ? err.code : -1;
}

describe('installPackage (zip)', () => {
  it('installs a zip app into install.dir and records bundle metadata', async () => {
    const box = makeBox();
    const outcome = await installPackage(zipRequest(box));
    expect(existsSync(box.target('Hello'))).toBe(true);
    expect(outcome.bundleId).toBe('com.example.hello');
    const record = getInstalled(loadState(box.root), 'hello');
    expect(record).toBeDefined();
    expect(record?.version).toBe('1.0.0');
    expect(record?.bundleId).toBe('com.example.hello');
    expect(record?.path).toBe(box.target('Hello'));
    expect(record?.sha256).toBe(ZIP_SHA);
    expect(record?.signature).toBeDefined();
    expect(readdirSync(path.join(box.root, 'cache'))).toEqual([]);
  });

  it('keeps the cache file and leaves no target when the sha256 mismatches', async () => {
    const box = makeBox();
    const bad: Artifact = { ...zipArtifact(ZIP_SHA), sha256: '0'.repeat(64) };
    const err = await installPackage(
      zipRequest(box, { artifact: bad, manifest: manifestFor('1.0.0', [bad]) }),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(MupError);
    expect(codeOf(err)).toBe(4);
    expect(existsSync(box.target('Hello'))).toBe(false);
    expect(existsSync(path.join(box.root, 'cache', 'hello-1.0.0.zip'))).toBe(true);
    expect(getInstalled(loadState(box.root), 'hello')).toBeUndefined();
  });

  it('warns (but still installs) when the bundle version differs from the manifest', async () => {
    const box = makeBox();
    const outcome = await installPackage(zipRequest(box, { version: '2.0.0' }));
    expect(outcome.warnings.some((warning) => warning.includes('does not match'))).toBe(true);
    expect(getInstalled(loadState(box.root), 'hello')?.version).toBe('2.0.0');
  });

  it('rejects pkg artifacts with exit code 7 before writing anything', async () => {
    const box = makeBox();
    const pkg: Artifact = {
      type: 'pkg',
      format: 'pkg',
      url: 'https://example.com/hello.pkg',
      sha256: '0'.repeat(64),
      install: { scope: 'user', dir: '~/Applications' },
    };
    const err = await installPackage(zipRequest(box, { artifact: pkg })).catch((e) => e);
    expect(codeOf(err)).toBe(7);
    expect(existsSync(box.target('Hello'))).toBe(false);
    expect(existsSync(box.root)).toBe(false);
  });

  it('rejects a target outside install.dir with exit code 1', async () => {
    const box = makeBox();
    const err = await installPackage(
      zipRequest(box, { targetPath: path.join(box.home, 'Elsewhere', 'Hello.app') }),
    ).catch((e) => e);
    expect(codeOf(err)).toBe(1);
  });
});

describe('installPackage --dry-run', () => {
  it('writes nothing and returns a JSON-serialisable outcome', async () => {
    const box = makeBox();
    const outcome = await installPackage(zipRequest(box, { dryRun: true }));
    expect(existsSync(box.target('Hello'))).toBe(false);
    expect(existsSync(path.join(box.root, 'cache'))).toBe(false);
    expect(existsSync(path.join(box.root, 'state', 'installed.json'))).toBe(false);
    expect(outcome.dryRun).toBe(true);
    expect(outcome.actions.length).toBeGreaterThan(0);
    const round = JSON.parse(JSON.stringify(outcome)) as { dryRun: boolean; plan: { targetPath: string } };
    expect(round.dryRun).toBe(true);
    expect(round.plan.targetPath).toBe(box.target('Hello'));
  });
});
