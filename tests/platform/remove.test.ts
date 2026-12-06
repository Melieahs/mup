import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { installPackage, removePackage } from '../../src/platform/install.js';
import { getInstalled, loadState, saveState, setInstalled } from '../../src/core/state.js';
import { MupError } from '../../src/core/errors.js';
import { FIXTURES, manifestFor, sandbox, sha256File, zipArtifact } from './helpers.js';
import type { Sandbox } from './helpers.js';

const ZIP_SHA = sha256File(path.join(FIXTURES, 'hello-1.0.0.zip'));
const boxes: Sandbox[] = [];

function makeBox(): Sandbox {
  const box = sandbox();
  boxes.push(box);
  return box;
}

async function installHello(box: Sandbox): Promise<void> {
  const artifact = zipArtifact(ZIP_SHA);
  await installPackage({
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
}

function codeOf(err: unknown): number {
  return err instanceof MupError ? err.code : -1;
}

afterEach(() => {
  for (const box of boxes.splice(0)) box.cleanup();
});

describe('removePackage', () => {
  it('removes the app and its record but keeps unrelated user data', async () => {
    const box = makeBox();
    await installHello(box);
    const userFile = path.join(box.home, 'userdata.txt');
    writeFileSync(userFile, 'keep me');
    const outcome = removePackage({ id: 'hello', root: box.root, targetDir: box.installDir });
    expect(existsSync(box.target('Hello'))).toBe(false);
    expect(getInstalled(loadState(box.root), 'hello')).toBeUndefined();
    expect(existsSync(userFile)).toBe(true);
    expect(outcome.path).toBe(box.target('Hello'));
  });

  it('refuses a recorded path outside install.dir and keeps the record', () => {
    const box = makeBox();
    const outside = path.join(box.home, 'Outside', 'Evil.app');
    saveState(
      setInstalled(loadState(box.root), 'evil', {
        version: '1.0.0',
        source: 'local',
        installedAt: new Date().toISOString(),
        path: outside,
        artifactIndex: 0,
      }),
      box.root,
    );
    let err: unknown;
    try {
      removePackage({ id: 'evil', root: box.root, targetDir: box.installDir });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(MupError);
    expect(codeOf(err)).toBe(1);
    expect(getInstalled(loadState(box.root), 'evil')).toBeDefined();
  });

  it('reports a package that is not installed with exit code 3', () => {
    const box = makeBox();
    let err: unknown;
    try {
      removePackage({ id: 'ghost', root: box.root, targetDir: box.installDir });
    } catch (caught) {
      err = caught;
    }
    expect(codeOf(err)).toBe(3);
  });

  it('--dry-run keeps both the bundle and the record', async () => {
    const box = makeBox();
    await installHello(box);
    const outcome = removePackage({ id: 'hello', root: box.root, targetDir: box.installDir, dryRun: true });
    expect(existsSync(box.target('Hello'))).toBe(true);
    expect(getInstalled(loadState(box.root), 'hello')).toBeDefined();
    expect(outcome.dryRun).toBe(true);
    expect(outcome.actions).toContain('remove ' + box.target('Hello'));
  });
});
