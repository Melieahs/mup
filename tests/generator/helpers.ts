import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GenDeps, Io } from '../../src/generator/types.js';
import type { ReleaseInfo } from '../../src/generator/types.js';

export const REPO_ROOT = new URL('../..', import.meta.url).pathname;
export const DEMO_APP = join(REPO_ROOT, 'tests/fixtures/generator/Demo.app');
export const DEMO_ZIP = join(REPO_ROOT, 'tests/fixtures/generator/Demo.zip');
export const FIXED_NOW = '2026-01-02T03:04:05Z';

export interface Capture {
  io: Io;
  stdout(): string;
  stderr(): string;
}

export function capture(): Capture {
  let out = '';
  let err = '';
  return {
    io: {
      stdout: (text) => { out += text; },
      stderr: (text) => { err += text; },
    },
    stdout: () => out,
    stderr: () => err,
  };
}

export function sandbox(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'mup-gen-test-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function deps(overrides: Partial<GenDeps> = {}): Partial<GenDeps> {
  return {
    version: '9.9.9',
    now: FIXED_NOW,
    home: '/Users/test',
    hostArch: 'x86_64',
    ...overrides,
  };
}

export function release(assets: ReleaseInfo['assets'], tag = 'v1.2.3'): ReleaseInfo {
  return {
    tag_name: tag,
    body: 'Release notes',
    target_commitish: '0123456789abcdef0123456789abcdef01234567',
    html_url: 'https://github.com/owner/repo/releases/tag/' + tag,
    assets,
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '100' },
  });
}

export function failingFetch(): typeof fetch {
  return (async () => {
    throw new Error('network access is forbidden in tests');
  }) as typeof fetch;
}
