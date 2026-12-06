import { describe, expect, it } from 'vitest';
import {
  EXIT,
  MupError,
  isMupError,
  type Config,
  type GlobalIndex,
  type InstalledRecord,
  type Manifest,
  type RepoIndex,
  type RepoMeta,
} from '../../src/types.js';
import { MupError as CoreMupError, EXIT as CORE_EXIT } from '../../src/core/types.js';

describe('src/types.ts barrel', () => {
  it('exposes the documented exit code table', () => {
    expect(EXIT).toEqual({
      OK: 0,
      RUNTIME: 1,
      USAGE: 2,
      NOT_FOUND: 3,
      VERIFY: 4,
      CANCELLED: 5,
      LOCKED: 6,
      UNSUPPORTED: 7,
      PARTIAL: 10,
    });
  });

  it('exposes MupError with code, reason and hint', () => {
    const err = new MupError(EXIT.NOT_FOUND, 'package not found: x', { reason: 'r', hint: 'h' });
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe(3);
    expect(err.reason).toBe('r');
    expect(err.hint).toBe('h');
    expect(isMupError(err)).toBe(true);
    expect(isMupError(new Error('plain'))).toBe(false);
  });

  it('re-exports the same MupError through core/types', () => {
    expect(CoreMupError).toBe(MupError);
    expect(CORE_EXIT).toEqual(EXIT);
  });

  it('carries the core document types', () => {
    const manifest: Manifest = {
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
    };
    const record: InstalledRecord = {
      version: manifest.version,
      source: 'fixture-local',
      installedAt: '2026-12-06T00:00:00.000Z',
      path: '/Users/tester/Applications/Demo.app',
      artifactIndex: 0,
    };
    const repoIndex: RepoIndex = {
      schemaVersion: 1,
      packages: [{ id: 'demo', name: 'Demo', version: '1.0.0', manifest: 'manifests/demo.json' }],
    };
    const repoMeta: RepoMeta = {
      schemaVersion: 1,
      name: 'fixture-local',
      path: '/tmp/fixture',
      kind: 'native',
      priority: 100,
      state: 'ok',
    };
    const config: Config = { schemaVersion: 1, install: { dir: '~/Applications' }, repos: [] };
    const globalIndex: GlobalIndex = { schemaVersion: 1, generatedAt: record.installedAt, packages: {} };
    expect(manifest.artifacts[0].format).toBe('zip');
    expect(repoIndex.packages[0].id).toBe('demo');
    expect(repoMeta.state).toBe('ok');
    expect(config.repos).toEqual([]);
    expect(globalIndex.packages).toEqual({});
  });
});
