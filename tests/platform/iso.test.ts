import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installPackage } from '../../src/platform/install.js';
import { unpackIso } from '../../src/platform/dmg.js';
import { getInstalled, loadState } from '../../src/core/state.js';
import { FIXTURES, isoArtifact, manifestFor, sandbox, sha256File } from './helpers.js';
import type { Sandbox } from './helpers.js';

// Same budget as the dmg suite: hdiutil attach/detach spawns real helpers.
const HDIUTIL_TIMEOUT_MS = 30_000;

const ISO_SHA = sha256File(path.join(FIXTURES, 'hello-1.0.0.iso'));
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

describe('ISO images (installPackage)', () => {
  it('mounts the ISO, copies the app into install.dir and detaches the mount', async () => {
    const box = makeBox();
    const artifact = isoArtifact(ISO_SHA);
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
    expect(hdiutilInfo().includes('mup-unpack-')).toBe(false);
  }, HDIUTIL_TIMEOUT_MS);

  it('unpackIso extracts the app and leaves no mount behind', () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'mup-iso-'));
    try {
      const unpacked = unpackIso(path.join(FIXTURES, 'hello-1.0.0.iso'), workDir);
      expect(existsSync(unpacked.appPath)).toBe(true);
      expect(unpacked.appPath.endsWith('Hello.app')).toBe(true);
      expect(hdiutilInfo().includes(workDir)).toBe(false);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, HDIUTIL_TIMEOUT_MS);

  it('verifies the declared SHA-256 before touching the image', async () => {
    const box = makeBox();
    const artifact = { ...isoArtifact(ISO_SHA), sha256: '0'.repeat(64) };
    await expect(
      installPackage({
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
      }),
    ).rejects.toMatchObject({ code: 4 });
    expect(existsSync(box.target('Hello'))).toBe(false);
  }, HDIUTIL_TIMEOUT_MS);
});
