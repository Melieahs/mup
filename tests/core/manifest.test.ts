import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkManifest,
  checkManifestRules,
  exitCodeForRule,
  loadManifest,
} from '../../src/core/manifest.js';
import { MupError } from '../../src/core/errors.js';

const fixturesDir = fileURLToPath(new URL('../fixtures/manifests/', import.meta.url));
const home = '/Users/example';

function fixture(name: string): string {
  return path.join(fixturesDir, name);
}

function load(name: string, id: string) {
  return loadManifest(fixture(name), { expectedId: id, home, sourceRoot: fixturesDir });
}

function expectMupError(fn: () => unknown): MupError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(MupError);
    return err as MupError;
  }
  throw new Error('expected the call to throw MupError');
}

function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    artifacts: [
      {
        type: 'app',
        format: 'zip',
        url: 'https://example.com/demo.zip',
        bundleName: 'Demo.app',
        install: { scope: 'user', dir: '~/Applications' },
      },
    ],
    ...overrides,
  };
}

describe('loadManifest', () => {
  it('accepts a valid fixture and returns typed data', () => {
    const manifest = load('valid.json', 'hello-zip');
    expect(manifest.id).toBe('hello-zip');
    expect(manifest.artifacts).toHaveLength(1);
    expect(manifest.artifacts[0].sha256).toHaveLength(64);
  });

  it('rejects a manifest with missing required fields', () => {
    const err = expectMupError(() => load('missing-field.json', 'missing-field'));
    expect(err.code).toBe(1);
    expect(err.message).toContain('invalid manifest missing-field: V2');
    expect(err.message).toContain('version');
    expect(err.reason).toContain('artifacts');
  });

  it('rejects a malformed sha256 with a reason', () => {
    const err = expectMupError(() => load('bad-sha256.json', 'bad-sha256'));
    expect(err.code).toBe(1);
    expect(err.message).toContain('V2');
    expect(err.message).toContain('sha256');
    expect(err.message).toContain('must match pattern');
  });

  it('rejects plain http artifact URLs with exit code 1', () => {
    const err = expectMupError(() => load('http-url.json', 'http-url'));
    expect(err.code).toBe(1);
    expect(err.message).toContain('V5');
    expect(err.message).toContain('http is not allowed');
  });

  it('rejects system scope with V8', () => {
    const err = expectMupError(() => load('system-scope.json', 'system-scope'));
    expect(err.code).toBe(1);
    expect(err.message).toContain('V8');
    expect(err.message).toContain('only "user" is supported');
  });

  it('rejects install.dir outside $HOME with V8', () => {
    const err = expectMupError(() => load('outside-home.json', 'outside-home'));
    expect(err.code).toBe(1);
    expect(err.message).toContain('V8');
    expect(err.message).toContain('inside $HOME');
  });

  it('rejects dangerous purge paths with V9 and lists every offender', () => {
    const err = expectMupError(() => load('unsafe-paths.json', 'unsafe-paths'));
    expect(err.code).toBe(1);
    expect(err.message).toContain('V9');
    expect(err.message).toContain('/System');
    expect(err.reason).toContain('/');
    expect(err.reason).toContain('..');
  });

  it('rejects wildcard purge and uninstall paths (V9 and the schema pattern)', () => {
    const issues = checkManifestRules(
      baseManifest({
        purge: { paths: ['~/Library/Application Support/*'] },
        uninstall: { paths: ['~/Library/Caches/app?'] },
      }),
      { home },
    );
    const v9 = issues.filter((issue) => issue.rule === 'V9');
    expect(v9).toHaveLength(2);
    expect(v9.map((issue) => issue.detail).join(' ')).toContain('wildcards are not supported');

    const schemaIssues = checkManifest(
      baseManifest({ purge: { paths: ['~/Library/Application Support/*'] } }),
      { home },
    );
    expect(
      schemaIssues.some((issue) => issue.rule === 'V2' && issue.detail.includes('purge.paths[0]')),
    ).toBe(true);
  });

  it('rejects an id that does not match the index entry', () => {
    const err = expectMupError(() => load('valid.json', 'something-else'));
    expect(err.code).toBe(1);
    expect(err.message).toContain('V3');
  });

  it('rejects invalid JSON with V1', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mup-manifest-'));
    const file = path.join(dir, 'broken.json');
    writeFileSync(file, '{ not json', 'utf8');
    const err = expectMupError(() => loadManifest(file, { home }));
    expect(err.code).toBe(1);
    expect(err.message).toContain('V1');
  });

  it('reports a missing manifest file', () => {
    const err = expectMupError(() => loadManifest(path.join(fixturesDir, 'nope.json'), { home }));
    expect(err.code).toBe(1);
    expect(err.message).toContain('manifest not found');
  });
});

describe('checkManifest rules', () => {
  it('accepts the baseline object', () => {
    expect(checkManifest(baseManifest(), { home })).toEqual([]);
  });

  it('rejects unknown top-level fields', () => {
    const issues = checkManifest(baseManifest({ futureField: true }), { home });
    expect(issues[0].rule).toBe('V2');
    expect(issues[0].detail).toContain('futureField');
  });

  it('V8: rejects a relative install.dir', () => {
    const manifest = baseManifest({
      artifacts: [
        {
          type: 'app',
          format: 'zip',
          url: 'https://example.com/demo.zip',
          bundleName: 'Demo.app',
          install: { scope: 'user', dir: 'Applications' },
        },
      ],
    });
    const issues = checkManifest(manifest, { home });
    expect(issues.map((issue) => issue.rule)).toContain('V8');
  });

  it('V4: rejects a whitespace-only version', () => {
    const issues = checkManifestRules(baseManifest({ version: '   ' }), { home });
    expect(issues.map((issue) => issue.rule)).toContain('V4');
  });

  it('V6: rejects file artifacts outside the source root', () => {
    const manifest = baseManifest({
      artifacts: [
        {
          type: 'app',
          format: 'zip',
          url: 'file:///tmp/elsewhere/demo.zip',
          bundleName: 'Demo.app',
          install: { scope: 'user', dir: '~/Applications' },
        },
      ],
    });
    const issues = checkManifest(manifest, { home, sourceRoot: '/tmp/source-root' });
    expect(issues.map((issue) => issue.rule)).toContain('V6');
  });

  it('allows file artifacts inside the source root', () => {
    const manifest = baseManifest({
      artifacts: [
        {
          type: 'app',
          format: 'zip',
          url: 'file:///tmp/source-root/artifacts/demo.zip',
          bundleName: 'Demo.app',
          install: { scope: 'user', dir: '~/Applications' },
        },
      ],
    });
    expect(checkManifest(manifest, { home, sourceRoot: '/tmp/source-root' })).toEqual([]);
  });

  it('V10: pkg artifacts are unsupported during install', () => {
    const manifest = baseManifest({
      artifacts: [
        {
          type: 'pkg',
          format: 'pkg',
          url: 'https://example.com/demo.pkg',
          install: { scope: 'user', dir: '~/Applications' },
        },
      ],
    });
    const issues = checkManifest(manifest, { home, phase: 'install' });
    expect(issues.map((issue) => issue.rule)).toContain('V10');
    expect(exitCodeForRule('V10')).toBe(7);
  });

  it('V11: rejects a manifest without a matching host architecture', () => {
    const manifest = baseManifest({
      artifacts: [
        {
          type: 'app',
          format: 'zip',
          url: 'https://example.com/demo.zip',
          arch: ['arm64'],
          bundleName: 'Demo.app',
          install: { scope: 'user', dir: '~/Applications' },
        },
      ],
    });
    const issues = checkManifest(manifest, { home, phase: 'install', hostArch: 'x86_64' });
    expect(issues.map((issue) => issue.rule)).toContain('V11');
    expect(exitCodeForRule('V11')).toBe(7);
  });

  it('V11: universal artifacts satisfy every host', () => {
    const manifest = baseManifest({
      artifacts: [
        {
          type: 'app',
          format: 'zip',
          url: 'https://example.com/demo.zip',
          arch: ['universal'],
          bundleName: 'Demo.app',
          install: { scope: 'user', dir: '~/Applications' },
        },
      ],
    });
    expect(checkManifest(manifest, { home, phase: 'install', hostArch: 'x86_64' })).toEqual([]);
  });

  it('V12: rejects a manifest that requires a newer macOS', () => {
    const manifest = baseManifest({ os: { min: '99.0' } });
    const issues = checkManifest(manifest, { home, phase: 'install', osVersion: '14.5' });
    expect(issues.map((issue) => issue.rule)).toContain('V12');
    expect(exitCodeForRule('V12')).toBe(7);
  });

  it('does not apply V10-V12 while only loading', () => {
    const manifest = baseManifest({
      os: { min: '99.0' },
      artifacts: [
        {
          type: 'pkg',
          format: 'pkg',
          url: 'https://example.com/demo.pkg',
          install: { scope: 'user', dir: '~/Applications' },
        },
      ],
    });
    expect(checkManifest(manifest, { home, hostArch: 'x86_64', osVersion: '14.5' })).toEqual([]);
  });
});
