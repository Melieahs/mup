import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installPackage } from '../../src/platform/install.js';
import { unpackDmg } from '../../src/platform/dmg.js';
import { getInstalled, loadState } from '../../src/core/state.js';
import { FIXTURES, dmgArtifact, manifestFor, sandbox, sha256File } from './helpers.js';
import type { Sandbox } from './helpers.js';

// hdiutil attach/detach spawns real helper processes; under a loaded CI box the
// default 5s budget is too tight and produces flaky failures (F14).
const HDIUTIL_TIMEOUT_MS = 30_000;

const DMG_SHA = sha256File(path.join(FIXTURES, 'hello-1.0.0.dmg'));
const boxes: Sandbox[] = [];

function makeBox(): Sandbox {
  const box = sandbox();
  boxes.push(box);
  return box;
}

function hdiutilInfo(): string {
  return execFileSync('hdiutil', ['info'], { encoding: 'utf8' });
}

afterEach(() => {
  for (const box of boxes.splice(0)) box.cleanup();
});

describe('installPackage (dmg)', () => {
  it('mounts the dmg, copies the app into install.dir and detaches the mount', async () => {
    const box = makeBox();
    const artifact = dmgArtifact(DMG_SHA);
    const outcome = await installPackage({
      id: 'hello',
      version: '1.0.0',
      source: 'local',
      manifest: manifestFor('1.0.0', [artifact]),
      artifact,
      artifactIndex: 0,
      targetDir: box.installDir,
      targetPath: box.target('Hello'),
      home: box.home,
      root: box.root,
    });
    expect(existsSync(box.target('Hello'))).toBe(true);
    expect(outcome.bundleId).toBe('com.example.hello');
    expect(getInstalled(loadState(box.root), 'hello')?.version).toBe('1.0.0');
    expect(readdirSync(path.join(box.root, 'cache'))).toEqual([]);
    const info = hdiutilInfo();
    expect(info.includes('mup-unpack-')).toBe(false);
  }, HDIUTIL_TIMEOUT_MS);

  it('unpackDmg extracts the app and leaves no mount behind', () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'mup-dmg-'));
    try {
      const unpacked = unpackDmg(path.join(FIXTURES, 'hello-1.0.0.dmg'), workDir);
      expect(existsSync(unpacked.appPath)).toBe(true);
      expect(unpacked.appPath.endsWith('Hello.app')).toBe(true);
      expect(hdiutilInfo().includes(workDir)).toBe(false);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, HDIUTIL_TIMEOUT_MS);
});
