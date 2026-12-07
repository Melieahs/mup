import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXIT } from '../../src/core/errors.js';
import { VERSION_PATTERN } from '../../src/core/version.js';
import { readSourceIndex } from '../../src/repo/source-index.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'mup-source-index-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeIndex(value: unknown): void {
  writeFileSync(path.join(root, 'index.json'), JSON.stringify(value), 'utf8');
}

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'hello', name: 'Hello', version: '1.0.0', manifest: 'manifests/hello.json', ...overrides };
}

function catchError(fn: () => unknown): { code?: number; message: string } {
  try {
    fn();
  } catch (err) {
    return err as { code?: number; message: string };
  }
  expect.unreachable('expected an error');
}

describe('readSourceIndex', () => {
  it('reads a valid index and keeps the entry order', () => {
    mkdirSync(path.join(root, 'manifests'));
    writeIndex({
      schemaVersion: 1,
      packages: [entry(), entry({ id: 'other', name: 'Other', version: '2.0.0' })],
    });
    const index = readSourceIndex(root);
    expect(index.packages.map((item) => item.id)).toEqual(['hello', 'other']);
  });

  it('rejects a version that is not a safe path segment (../../evil)', () => {
    // A version becomes backups/<id>/<version> (and a cache file name), so an
    // index entry must be validated when the source is read, not later.
    expect(VERSION_PATTERN.test('../../evil')).toBe(false);
    writeIndex({ schemaVersion: 1, packages: [entry({ version: '../../evil' })] });
    const err = catchError(() => readSourceIndex(root));
    expect(err.code).toBe(EXIT.RUNTIME);
    expect(err.message).toContain('invalid repository');
    expect(err.message).toContain('packages[0].version');
    expect(err.message).toContain('must match');
  });

  it('rejects an id or manifest that would escape the source root', () => {
    writeIndex({ schemaVersion: 1, packages: [entry({ id: '../evil' })] });
    expect(catchError(() => readSourceIndex(root)).message).toContain('packages[0].id');

    writeIndex({ schemaVersion: 1, packages: [entry({ manifest: '../evil.json' })] });
    expect(catchError(() => readSourceIndex(root)).message).toContain('escapes the source root');

    writeIndex({ schemaVersion: 1, packages: [entry({ manifest: '/etc/passwd' })] });
    expect(catchError(() => readSourceIndex(root)).message).toContain('must be relative');
  });

  it('rejects broken index files with the source path in the message', () => {
    expect(catchError(() => readSourceIndex(path.join(root, 'missing'))).message).toContain('directory not found');

    writeFileSync(path.join(root, 'index.json'), '{ not json', 'utf8');
    expect(catchError(() => readSourceIndex(root)).message).toContain('not valid JSON');

    writeIndex({ schemaVersion: 2, packages: [] });
    expect(catchError(() => readSourceIndex(root)).message).toContain('schemaVersion must be 1');

    writeIndex({ schemaVersion: 1, packages: 'nope' });
    expect(catchError(() => readSourceIndex(root)).message).toContain('packages must be an array');
  });
});
