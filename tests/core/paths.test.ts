import { describe, expect, it, afterEach } from 'vitest';
import path from 'node:path';
import {
  expandTilde,
  homeDir,
  isUnder,
  isUnsafePath,
  resolveRoot,
  rootPaths,
} from '../../src/core/paths.js';
import { MupError } from '../../src/core/errors.js';

const originalHome = process.env.HOME;
const originalRoot = process.env.MUP_ROOT;

afterEach(() => {
  process.env.HOME = originalHome;
  if (originalRoot === undefined) {
    delete process.env.MUP_ROOT;
  } else {
    process.env.MUP_ROOT = originalRoot;
  }
});

describe('resolveRoot', () => {
  it('prefers the explicit argument', () => {
    process.env.MUP_ROOT = '/tmp/from-env';
    expect(resolveRoot('/tmp/explicit')).toBe('/tmp/explicit');
  });

  it('prefers MUP_ROOT over ~/.mup', () => {
    process.env.HOME = '/Users/tester';
    process.env.MUP_ROOT = '/tmp/from-env';
    expect(resolveRoot()).toBe('/tmp/from-env');
  });

  it('defaults to $HOME/.mup and resolves relative roots', () => {
    process.env.HOME = '/Users/tester';
    delete process.env.MUP_ROOT;
    expect(resolveRoot()).toBe('/Users/tester/.mup');
    expect(resolveRoot('relative/root')).toBe(path.resolve('relative/root'));
  });

  it('fails with a clear error when HOME is missing', () => {
    delete process.env.HOME;
    expect(() => resolveRoot()).toThrowError(MupError);
    expect(() => homeDir()).toThrowError(/HOME is not set/);
  });
});

describe('rootPaths', () => {
  it('derives every document from the root', () => {
    const paths = rootPaths('/tmp/mup-root');
    expect(paths.configFile).toBe('/tmp/mup-root/config.json');
    expect(paths.stateFile).toBe('/tmp/mup-root/state/installed.json');
    expect(paths.indexPath).toBe('/tmp/mup-root/index/index.json');
    expect(paths.lockFile).toBe('/tmp/mup-root/locks/state.lock');
  });
});

describe('expandTilde', () => {
  it('expands ~ and ~/ prefixes against HOME', () => {
    process.env.HOME = '/Users/tester';
    expect(expandTilde('~/Applications')).toBe('/Users/tester/Applications');
    expect(expandTilde('~')).toBe('/Users/tester');
    expect(expandTilde('/opt/local')).toBe('/opt/local');
  });
});

describe('isUnder', () => {
  it('accepts the parent itself and descendants only', () => {
    expect(isUnder('/a/b', '/a/b')).toBe(true);
    expect(isUnder('/a/b', '/a/b/c/d')).toBe(true);
    expect(isUnder('/a/b', '/a/bc')).toBe(false);
    expect(isUnder('/a/b', '/a')).toBe(false);
    expect(isUnder('/a/b', '/a/b/../c')).toBe(false);
  });
});

describe('isUnsafePath', () => {
  it('rejects system locations', () => {
    for (const candidate of [
      '/',
      '/System',
      '/System/Library/CoreServices',
      '/usr',
      '/usr/local/bin/tool',
      '/bin/sh',
      '/sbin',
      '/etc/hosts',
      '/Applications',
      '/Applications/Safari.app',
    ]) {
      expect(isUnsafePath(candidate), candidate).toBe(true);
    }
  });

  it('rejects traversal and relative paths', () => {
    for (const candidate of ['', 'relative/path', '/tmp/../etc/passwd', '~/Library/../../etc/passwd', '..']) {
      expect(isUnsafePath(candidate), candidate).toBe(true);
    }
  });

  it('rejects a bare ~ but keeps ~/ paths safe', () => {
    expect(isUnsafePath('~')).toBe(true);
    expect(isUnsafePath('~/.ssh')).toBe(false);
    expect(isUnsafePath('~/Library/Application Support/Hello')).toBe(false);
  });

  it('accepts ordinary home locations', () => {
    for (const candidate of [
      '~/Library/Application Support/Hello Zip',
      '~/Applications/Hello Zip.app',
      '/Users/tester/Applications/Hello Zip.app',
      '/tmp/mup-cache/hello.zip',
    ]) {
      expect(isUnsafePath(candidate), candidate).toBe(false);
    }
  });
});
