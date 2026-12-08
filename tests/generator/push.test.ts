import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT, MupError } from '../../src/core/errors.js';
import { pushSource } from '../../src/generator/submit.js';
import { serializeManifest } from '../../src/generator/emit.js';
import type { GenDeps, Manifest } from '../../src/generator/types.js';
import { FIXED_NOW, jsonResponse } from './helpers.js';

interface Call {
  method: string;
  url: string;
  query: string;
  body: unknown;
}

type Handler = (method: string, path: string, query: URL, body: unknown) => Response | undefined;

function makeFetch(handler: Handler, calls: Call[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    let body: unknown = undefined;
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    calls.push({ method, url: url.pathname, query: url.search, body });
    const path = url.pathname.replace(/^\/repos\/Melieahs\/mup-personal/, '');
    const response = handler(method, path, url, body);
    if (response === undefined) throw new Error('unexpected call ' + method + ' ' + url.pathname);
    return response;
  }) as typeof fetch;
}

function fakeDeps(fetchImpl: typeof fetch, home = '', env: Record<string, string | undefined> = { MUP_GITHUB_TOKEN: 'token-1' }): GenDeps {
  return {
    fetchImpl,
    run: () => ({ ok: true, status: 0, stdout: '26.7.3\n', stderr: '', timedOut: false }),
    version: '0.0.0-test',
    now: FIXED_NOW,
    home,
    hostArch: 'x86_64',
    env,
  } as GenDeps;
}

function manifestFixture(id = 'test-app', version = '1.0.0'): Manifest {
  return {
    schemaVersion: 1,
    id,
    name: 'Test App',
    version,
    artifacts: [
      {
        type: 'app',
        format: 'zip',
        url: 'https://example.com/downloads/' + id + '-' + version + '.zip',
        sha256: 'a'.repeat(64),
        bundleName: 'TestApp.app',
        install: { scope: 'user', dir: '~/Applications', target: 'TestApp.app' },
      },
    ],
    provenance: { converter: { name: 'mup-gen', version: '0.0.0-test', protocol: 1 }, convertedAt: FIXED_NOW },
  } as Manifest;
}

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

const emptyHome = (): string => mkdtempSync(join(tmpdir(), 'mup-push-home-'));

function indexFixture(): string {
  return JSON.stringify({
    schemaVersion: 1,
    packages: [{ id: 'other', name: 'Other', version: '1.0.0', manifest: 'manifests/other.json' }],
  }, null, 2) + '\n';
}

function baseHandler(overrides: Record<string, Handler> = {}): Handler {
  return (method, path) => {
    const key = method + ' ' + path;
    const override = overrides[key];
    if (override !== undefined) return override(method, path, new URL('https://api.github.com' + path), undefined);
    if (key === 'GET /git/ref/heads/main') return jsonResponse({ object: { sha: 'baseSha' } });
    if (key === 'GET /git/commits/baseSha') return jsonResponse({ tree: { sha: 'baseTree' } });
    if (key === 'GET /contents/manifests/test-app.json') return jsonResponse({ message: 'Not Found' }, 404);
    if (key === 'GET /contents/index.json') return jsonResponse({ encoding: 'base64', content: b64(indexFixture()) });
    if (key === 'POST /git/blobs') return jsonResponse({ sha: 'blob' + String(Math.random()).slice(2, 6) }, 201);
    if (key === 'POST /git/trees') return jsonResponse({ sha: 'newTree' }, 201);
    if (key === 'POST /git/commits') return jsonResponse({ sha: 'commitSha1' }, 201);
    if (key === 'PATCH /git/refs/heads/main') return jsonResponse({}, 200);
    return undefined;
  };
}

describe('pushSource', () => {
  it('dry run lists the files without any network call', async () => {
    const calls: Call[] = [];
    const result = await pushSource(manifestFixture(), { dryRun: true }, fakeDeps(makeFetch(() => undefined, calls), emptyHome()));
    expect(result.dryRun).toBe(true);
    expect(result.repo).toBe('Melieahs/mup-personal');
    expect(result.branch).toBe('main');
    expect(result.files).toEqual([
      { path: 'manifests/test-app.json', action: 'create' },
      { path: 'index.json', action: 'update' },
    ]);
    expect(calls).toEqual([]);
  });

  it('refuses to push without a token and exits 5', async () => {
    const calls: Call[] = [];
    try {
      await pushSource(manifestFixture(), {}, fakeDeps(makeFetch(() => undefined, calls), emptyHome(), {}));
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(MupError);
      expect((error as MupError).code).toBe(EXIT.CANCELLED);
      expect((error as MupError).message).toMatch(/no GitHub token/i);
    }
    expect(calls).toEqual([]);
  });

  it('commits manifest and index in one commit and fast-forwards main', async () => {
    const calls: Call[] = [];
    const result = await pushSource(manifestFixture(), {}, fakeDeps(makeFetch(baseHandler(), calls), emptyHome()));
    expect(result.commitSha).toBe('commitSha1');
    expect(result.commitUrl).toBe('https://github.com/Melieahs/mup-personal/commit/commitSha1');
    expect(result.files).toEqual([
      { path: 'manifests/test-app.json', action: 'create' },
      { path: 'index.json', action: 'update' },
    ]);
    const treeCall = calls.find((call) => call.method === 'POST' && call.url === '/repos/Melieahs/mup-personal/git/trees');
    expect(treeCall?.body).toMatchObject({
      base_tree: 'baseTree',
      tree: [
        { path: 'manifests/test-app.json', mode: '100644', type: 'blob' },
        { path: 'index.json', mode: '100644', type: 'blob' },
      ],
    });
    const commitCall = calls.find((call) => call.method === 'POST' && call.url === '/repos/Melieahs/mup-personal/git/commits');
    expect(commitCall?.body).toMatchObject({ message: 'mup-gen: add test-app 1.0.0', tree: 'newTree', parents: ['baseSha'] });
    const refCall = calls.find((call) => call.method === 'PATCH' && call.url === '/repos/Melieahs/mup-personal/git/refs/heads/main');
    expect(refCall?.body).toMatchObject({ sha: 'commitSha1', force: false });
    const indexBlob = calls.filter((call) => call.method === 'POST' && call.url === '/repos/Melieahs/mup-personal/git/blobs')[1];
    const indexText = Buffer.from(String((indexBlob?.body as { content?: string }).content ?? ''), 'base64').toString('utf8');
    expect(JSON.parse(indexText)).toMatchObject({
      schemaVersion: 1,
      packages: [
        { id: 'other', name: 'Other', version: '1.0.0', manifest: 'manifests/other.json' },
        { id: 'test-app', name: 'Test App', version: '1.0.0', manifest: 'manifests/test-app.json' },
      ],
    });
  });

  it('strips timestamps when comparing, so a re-run is alreadyPresent', async () => {
    const calls: Call[] = [];
    const existing = JSON.stringify({
      provenance: { converter: { name: 'mup-gen', version: '0.0.0-test', protocol: 1 }, convertedAt: '2026-01-01T00:00:00.000Z' },
      version: '1.0.0',
      name: 'Test App',
      id: 'test-app',
      schemaVersion: 1,
      artifacts: manifestFixture().artifacts,
    }, null, 2) + '\n';
    const result = await pushSource(manifestFixture(), {}, fakeDeps(makeFetch(baseHandler({
      'GET /contents/manifests/test-app.json': () => jsonResponse({ encoding: 'base64', content: b64(existing) }),
    }), calls), emptyHome()));
    expect(result.alreadyPresent).toBe(true);
    expect(result.files).toEqual([{ path: 'manifests/test-app.json', action: 'unchanged' }]);
    expect(calls.some((call) => call.method !== 'GET')).toBe(false);
  });

  it('rejects different content without --force and writes nothing', async () => {
    const calls: Call[] = [];
    const existing = serializeManifest(manifestFixture('test-app', '0.9.0'));
    try {
      await pushSource(manifestFixture(), {}, fakeDeps(makeFetch(baseHandler({
        'GET /contents/manifests/test-app.json': () => jsonResponse({ encoding: 'base64', content: b64(existing) }),
      }), calls), emptyHome()));
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(MupError);
      expect((error as MupError).code).toBe(EXIT.RUNTIME);
      expect((error as MupError).message).toMatch(/different content/i);
      expect((error as MupError).hint).toMatch(/--force/);
    }
    expect(calls.some((call) => call.method !== 'GET')).toBe(false);
  });

  it('overwrites different content with --force', async () => {
    const calls: Call[] = [];
    const existing = serializeManifest(manifestFixture('test-app', '0.9.0'));
    const result = await pushSource(manifestFixture(), { force: true }, fakeDeps(makeFetch(baseHandler({
      'GET /contents/manifests/test-app.json': () => jsonResponse({ encoding: 'base64', content: b64(existing) }),
    }), calls), emptyHome()));
    expect(result.files[0]).toEqual({ path: 'manifests/test-app.json', action: 'update' });
    const manifestBlob = calls.filter((call) => call.method === 'POST' && call.url === '/repos/Melieahs/mup-personal/git/blobs')[0];
    const text = Buffer.from(String((manifestBlob?.body as { content?: string }).content ?? ''), 'base64').toString('utf8');
    expect(JSON.parse(text).version).toBe('1.0.0');
  });

  it('skips index.json entirely with index: false', async () => {
    const calls: Call[] = [];
    const result = await pushSource(manifestFixture(), { index: false }, fakeDeps(makeFetch(baseHandler(), calls), emptyHome()));
    expect(result.files).toEqual([{ path: 'manifests/test-app.json', action: 'create' }]);
    expect(calls.some((call) => call.url.endsWith('/contents/index.json'))).toBe(false);
    expect(calls.some((call) => call.url === '/repos/Melieahs/mup-personal/git/blobs')).toBe(true);
  });

  it('fails with exit 3 when the branch does not exist', async () => {
    const calls: Call[] = [];
    try {
      await pushSource(manifestFixture(), {}, fakeDeps(makeFetch(baseHandler({
        'GET /git/ref/heads/main': () => jsonResponse({ message: 'Not Found' }, 404),
      }), calls), emptyHome()));
      throw new Error('should have thrown');
    } catch (error) {
      expect((error as MupError).code).toBe(EXIT.NOT_FOUND);
    }
  });

  it('supports a custom directory and index location', async () => {
    const calls: Call[] = [];
    const result = await pushSource(manifestFixture(), { dir: 'manual/manifests', index: false }, fakeDeps(makeFetch(baseHandler({
      'GET /contents/manual/manifests/test-app.json': () => jsonResponse({ message: 'Not Found' }, 404),
      'GET /git/ref/heads/main': () => jsonResponse({ object: { sha: 'baseSha' } }),
      'GET /git/commits/baseSha': () => jsonResponse({ tree: { sha: 'baseTree' } }),
    }), calls), emptyHome()));
    expect(result.files).toEqual([{ path: 'manual/manifests/test-app.json', action: 'create' }]);
  });
});
