import { describe, expect, it, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  allowInsecureHttp,
  defaultConfig,
  installDirOf,
  loadConfig,
  removeRepo,
  upsertRepo,
  validateConfig,
  writeConfig,
} from '../../src/core/config.js';
import { MupError } from '../../src/core/errors.js';
import { rootPaths } from '../../src/core/paths.js';

const originalHome = process.env.HOME;

afterEach(() => {
  process.env.HOME = originalHome;
});

function tempRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'mup-config-'));
}

describe('loadConfig', () => {
  it('returns the default config when the file is missing and creates nothing', () => {
    const root = tempRoot();
    const loaded = loadConfig(root);
    expect(loaded.exists).toBe(false);
    expect(loaded.config).toEqual({
      schemaVersion: 1,
      install: { dir: '~/Applications' },
      repos: [],
    });
  });

  it('round-trips a written config and keeps unknown fields', () => {
    const root = tempRoot();
    const config = {
      schemaVersion: 1 as const,
      install: { dir: '~/Applications', futureInstallKey: true },
      repos: [
        { name: 'fixture-local', kind: 'native' as const, path: '/tmp/fixture', priority: 100 },
      ],
      futureTopLevel: { keep: 'me' },
    };
    writeConfig(config, root);
    const loaded = loadConfig(root);
    expect(loaded.exists).toBe(true);
    expect(loaded.config).toEqual(config);
  });

  it('rejects corrupt JSON with exit code 1', () => {
    const root = tempRoot();
    const paths = rootPaths(root);
    mkdirSync(root, { recursive: true });
    writeFileSync(paths.configFile, '{ nope', 'utf8');
    try {
      loadConfig(root);
      throw new Error('expected loadConfig to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(MupError);
      expect((err as MupError).code).toBe(1);
      expect((err as MupError).message).toContain('corrupt config file');
    }
  });

  it('rejects an unsupported schemaVersion', () => {
    const root = tempRoot();
    writeFileSync(path.join(root, 'config.json'), JSON.stringify({ schemaVersion: 2 }), 'utf8');
    expect(() => loadConfig(root)).toThrowError(MupError);
    try {
      loadConfig(root);
    } catch (err) {
      expect((err as MupError).reason).toContain('schemaVersion must be 1');
    }
  });
});

describe('validateConfig', () => {
  it('rejects duplicate repo names', () => {
    expect(() =>
      validateConfig({
        schemaVersion: 1,
        install: { dir: '~/Applications' },
        repos: [
          { name: 'dup', kind: 'native', path: '/tmp/a' },
          { name: 'dup', kind: 'native', path: '/tmp/b' },
        ],
      }),
    ).toThrowError(MupError);
    try {
      validateConfig({
        schemaVersion: 1,
        install: { dir: '~/Applications' },
        repos: [
          { name: 'dup', kind: 'native', path: '/tmp/a' },
          { name: 'dup', kind: 'native', path: '/tmp/b' },
        ],
      });
    } catch (err) {
      expect((err as MupError).reason).toContain('duplicate repo name');
    }
  });

  it('rejects an invalid repo kind and a malformed install block', () => {
    expect(() =>
      validateConfig({ schemaVersion: 1, install: { dir: '' }, repos: [] }),
    ).toThrowError(MupError);
    try {
      validateConfig({ schemaVersion: 1, install: { dir: '' }, repos: [] });
    } catch (err) {
      expect((err as MupError).reason).toContain('install.dir');
    }
    expect(() =>
      validateConfig({
        schemaVersion: 1,
        install: { dir: '~/Applications' },
        repos: [{ name: 'x', kind: 'brew', path: '/tmp/x' }],
      }),
    ).toThrowError(MupError);
    try {
      validateConfig({
        schemaVersion: 1,
        install: { dir: '~/Applications' },
        repos: [{ name: 'x', kind: 'brew', path: '/tmp/x' }],
      });
    } catch (err) {
      expect((err as MupError).reason).toContain('kind');
    }
  });
});

describe('repo helpers', () => {
  it('upsertRepo replaces an existing entry and removeRepo reports absence', () => {
    const base = defaultConfig();
    const added = upsertRepo(base, { name: 'local', kind: 'native', path: '/tmp/a' });
    expect(added.repos).toHaveLength(1);
    const replaced = upsertRepo(added, { name: 'local', kind: 'native', path: '/tmp/b', priority: 5 });
    expect(replaced.repos).toHaveLength(1);
    expect(replaced.repos[0].path).toBe('/tmp/b');
    expect(removeRepo(replaced, 'nope')).toBeNull();
    expect(removeRepo(replaced, 'local')?.repos).toEqual([]);
  });
});

describe('installDirOf', () => {
  it('expands a leading tilde using HOME', () => {
    process.env.HOME = '/Users/tester';
    expect(installDirOf({ ...defaultConfig(), install: { dir: '~/Applications' } })).toBe(
      '/Users/tester/Applications',
    );
    expect(installDirOf({ ...defaultConfig(), install: { dir: '/tmp/apps' } })).toBe('/tmp/apps');
  });
});

describe('security.allowInsecureHttp', () => {
  it('defaults to false and reads a boolean opt-in', () => {
    expect(allowInsecureHttp(defaultConfig())).toBe(false);
    const config = { ...defaultConfig(), security: { allowInsecureHttp: true } };
    expect(() => validateConfig(config)).not.toThrow();
    expect(allowInsecureHttp(config)).toBe(true);
  });

  it('rejects a non-boolean allowInsecureHttp', () => {
    expect(() =>
      validateConfig({ ...defaultConfig(), security: { allowInsecureHttp: 'yes' } as never }),
    ).toThrowError(MupError);
  });
});
