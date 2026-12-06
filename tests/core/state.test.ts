import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  emptyState,
  getInstalled,
  installedIds,
  loadState,
  removeInstalled,
  saveState,
  setInstalled,
} from '../../src/core/state.js';
import { MupError } from '../../src/core/errors.js';
import { rootPaths } from '../../src/core/paths.js';

function tempRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'mup-state-'));
}

const record = {
  version: '1.2.3',
  source: 'fixture-local',
  installedAt: '2026-12-06T00:00:00.000Z',
  path: '/Users/tester/Applications/Hello Zip.app',
  bundleId: 'com.example.hello-zip',
  sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  artifactIndex: 0,
};

describe('loadState', () => {
  it('treats a missing file as empty state without creating anything', () => {
    const root = tempRoot();
    const state = loadState(root);
    expect(state).toEqual({ schemaVersion: 1, packages: {} });
    expect(readdirSync(root)).toEqual([]);
  });

  it('rejects corrupt JSON with exit code 1', () => {
    const root = tempRoot();
    const paths = rootPaths(root);
    mkdirSync(path.dirname(paths.stateFile), { recursive: true });
    writeFileSync(paths.stateFile, '{ broken', 'utf8');
    try {
      loadState(root);
      throw new Error('expected loadState to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(MupError);
      expect((err as MupError).code).toBe(1);
      expect((err as MupError).message).toContain('corrupt state file');
    }
  });

  it('rejects an unsupported schemaVersion', () => {
    const root = tempRoot();
    const paths = rootPaths(root);
    mkdirSync(path.dirname(paths.stateFile), { recursive: true });
    writeFileSync(paths.stateFile, JSON.stringify({ schemaVersion: 2, packages: {} }), 'utf8');
    expect(() => loadState(root)).toThrowError(/corrupt state file/);
  });
});

describe('saveState', () => {
  it('round-trips records and leaves no temporary files behind', () => {
    const root = tempRoot();
    const paths = rootPaths(root);
    const state = setInstalled(emptyState(), 'hello-zip', record);
    saveState(state, root);

    expect(loadState(root)).toEqual(state);
    const entries = readdirSync(paths.stateDir);
    expect(entries).toEqual(['installed.json']);
    const text = readFileSync(paths.stateFile, 'utf8');
    expect(text.endsWith('}\n') || text.endsWith('}')).toBe(true);
    expect(JSON.parse(text).packages['hello-zip'].version).toBe('1.2.3');
  });

  it('preserves unknown fields across read-modify-write', () => {
    const root = tempRoot();
    const paths = rootPaths(root);
    mkdirSync(paths.stateDir, { recursive: true });
    writeFileSync(
      paths.stateFile,
      JSON.stringify({ schemaVersion: 1, packages: {}, futureField: { keep: true } }),
      'utf8',
    );
    const state = loadState(root);
    saveState(setInstalled(state, 'hello-zip', record), root);
    const reloaded = JSON.parse(readFileSync(paths.stateFile, 'utf8'));
    expect(reloaded.futureField).toEqual({ keep: true });
  });

  it('overwrites atomically: a second save replaces the previous document', () => {
    const root = tempRoot();
    saveState(setInstalled(emptyState(), 'hello-zip', record), root);
    saveState(emptyState(), root);
    expect(loadState(root).packages).toEqual({});
  });
});

describe('state helpers', () => {
  it('setInstalled is immutable and getInstalled reads it back', () => {
    const base = emptyState();
    const next = setInstalled(base, 'hello-zip', record);
    expect(base.packages).toEqual({});
    expect(getInstalled(next, 'hello-zip')).toEqual(record);
    expect(getInstalled(next, 'missing')).toBeUndefined();
  });

  it('removeInstalled removes and reports absence', () => {
    const withRecord = setInstalled(emptyState(), 'hello-zip', record);
    expect(removeInstalled(withRecord, 'missing')).toBeNull();
    expect(removeInstalled(withRecord, 'hello-zip')?.packages).toEqual({});
  });

  it('installedIds is sorted', () => {
    let state = emptyState();
    state = setInstalled(state, 'zeta', record);
    state = setInstalled(state, 'alpha', record);
    expect(installedIds(state)).toEqual(['alpha', 'zeta']);
  });
});
