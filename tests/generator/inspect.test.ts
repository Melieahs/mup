import { describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCmd } from '../../src/platform/exec.js';
import {
  assertArchMatches, inspectArchive, inspectBundle, normalizeArchs,
} from '../../src/generator/inspect.js';
import { DEMO_APP, DEMO_ZIP, sandbox } from './helpers.js';

function codeOf(fn: () => unknown): number {
  try {
    fn();
  } catch (err) {
    return (err as { code?: number }).code ?? 0;
  }
  throw new Error('expected an error');
}

describe('inspect helpers', () => {
  it('normalizes lipo output to manifest architectures', () => {
    expect(normalizeArchs('x86_64 arm64')).toEqual(['universal']);
    expect(normalizeArchs('arm64 x86_64')).toEqual(['universal']);
    expect(normalizeArchs('arm64')).toEqual(['arm64']);
    expect(normalizeArchs('arm64e')).toEqual(['arm64']);
    expect(normalizeArchs('x86_64')).toEqual(['x86_64']);
    expect(normalizeArchs('i386')).toEqual(['x86_64']);
  });

  it('rejects empty lipo output as unsupported', () => {
    expect(codeOf(() => normalizeArchs('   '))).toBe(7);
  });

  it('checks --arch against the measured architectures', () => {
    expect(() => assertArchMatches(['universal'], 'arm64', true)).not.toThrow();
    expect(() => assertArchMatches(['arm64'], 'universal', true)).toThrow(/architecture mismatch/);
    expect(codeOf(() => assertArchMatches(['arm64'], 'x86_64', true))).toBe(7);
    expect(() => assertArchMatches(['arm64'], 'x86_64', false)).not.toThrow();
  });

  it('reads Info.plist and lipo from the Demo fixture', () => {
    const bundle = inspectBundle(DEMO_APP, runCmd);
    expect(bundle.bundleId).toBe('com.example.demo');
    expect(bundle.displayName).toBe('Demo App');
    expect(bundle.bundleName).toBe('Demo.app');
    expect(bundle.shortVersion).toBe('1.2.3');
    expect(bundle.bundleVersion).toBe('1.2.3');
    expect(bundle.minOs).toBe('13.0');
    expect(bundle.uiElement).toBe(false);
    expect(bundle.archs).toEqual(['universal']);
  });

  it('keeps the real .app name when inspecting a dmg', () => {
    const box = sandbox();
    try {
      const dmg = join(box.dir, 'Demo.dmg');
      const created = runCmd('hdiutil', [
        'create', '-volname', 'Demo', '-srcfolder', DEMO_APP, '-ov', '-format', 'UDZO', dmg,
      ], { timeoutMs: 120_000 });
      expect(created.ok).toBe(true);
      const bundle = inspectArchive(dmg, 'dmg', join(box.dir, 'work'), runCmd);
      expect(bundle.bundleName).toBe('Demo.app');
      expect(bundle.appPath.endsWith('/Demo.app')).toBe(true);
      expect(bundle.appPath).not.toMatch(/inspected\.app$/);
      expect(bundle.bundleId).toBe('com.example.demo');
    } finally {
      box.cleanup();
    }
  }, 60_000);

  it('unpacks an archive and locates its single .app bundle', () => {
    const box = sandbox();
    try {
      const bundle = inspectArchive(DEMO_ZIP, 'zip', join(box.dir, 'work'), runCmd);
      expect(bundle.bundleId).toBe('com.example.demo');
      expect(bundle.archs).toEqual(['universal']);
    } finally {
      box.cleanup();
    }
  });

  it('rejects a directory that is not an .app bundle', () => {
    const box = sandbox();
    try {
      const dir = join(box.dir, 'plain');
      mkdirSync(dir, { recursive: true });
      expect(codeOf(() => inspectBundle(dir, runCmd))).toBe(2);
    } finally {
      box.cleanup();
    }
  });
});
