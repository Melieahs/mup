import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sniffContainer } from '../../src/platform/sniff.js';
import { unpackArtifact } from '../../src/platform/unpack.js';
import { MupError } from '../../src/core/errors.js';
import { FIXTURES } from './helpers.js';
import type { Artifact } from '../../src/types.js';

const ZIP = path.join(FIXTURES, 'hello-1.0.0.zip');
const DMG = path.join(FIXTURES, 'hello-1.0.0.dmg');
const ISO = path.join(FIXTURES, 'hello-1.0.0.iso');

function declared(format: Artifact['format'], file: string): Artifact {
  return {
    type: 'app',
    format,
    url: 'file://' + file,
    bundleName: 'Hello.app',
    install: { scope: 'user', dir: '~/Applications' },
  } as Artifact;
}

function scratch(): string {
  return mkdtempSync(path.join(tmpdir(), 'mup-sniff-'));
}

describe('container sniffing', () => {
  it('recognises the containers mup installs', () => {
    expect(sniffContainer(ZIP)).toBe('zip');
    expect(sniffContainer(DMG)).toBe('dmg');
    expect(sniffContainer(ISO)).toBe('iso');
  });

  it('returns null for bytes it cannot classify', () => {
    const dir = scratch();
    try {
      const odd = path.join(dir, 'odd.bin');
      writeFileSync(odd, 'not an archive');
      expect(sniffContainer(odd)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a dmg declared as zip before unpacking it', () => {
    const dir = scratch();
    try {
      expect(() => unpackArtifact(declared('zip', DMG), DMG, dir)).toThrow(MupError);
      let caught: MupError | null = null;
      try {
        unpackArtifact(declared('zip', DMG), DMG, dir);
      } catch (err) {
        caught = err as MupError;
      }
      expect(caught?.code).toBe(4);
      expect(caught?.message).toContain('manifest declares zip');
      expect(caught?.message).toContain('is a dmg');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses an ISO declared as zip before unpacking it', () => {
    const dir = scratch();
    try {
      let caught: MupError | null = null;
      try {
        unpackArtifact(declared('zip', ISO), ISO, dir);
      } catch (err) {
        caught = err as MupError;
      }
      expect(caught?.code).toBe(4);
      expect(caught?.message).toContain('is an iso');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('unpacks normally when the declared format matches the bytes', () => {
    const dir = scratch();
    try {
      const out = unpackArtifact(declared('zip', ZIP), ZIP, dir);
      expect(path.basename(out.appPath)).toBe('Hello.app');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
