import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkManifest } from '../../src/core/manifest.js';
import { EXIT, MupError } from '../../src/core/errors.js';
import { submitManual } from '../../src/generator/submit.js';
import type { GenDeps, Manifest } from '../../src/generator/types.js';
import { FIXED_NOW, jsonResponse } from './helpers.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = new URL('../..', import.meta.url).pathname;

interface Call {
  method: string;
  url: string;
  body: unknown;
  headers?: Record<string, unknown>;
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
    calls.push({ method, url: url.pathname, body, headers: init?.headers as Record<string, unknown> | undefined });
    const path = url.pathname.replace(/^\/repos\/Melieahs\/mup-packages/, '');
    const response = handler(method, path, url, body);
    if (response === undefined) {
      throw new Error('unexpected call ' + method + ' ' + url.pathname);
    }
    return response;
  }) as typeof fetch;
}

function fakeDeps(fetchImpl: typeof fetch, home = '', env: Record<string, string | undefined> = {}): GenDeps {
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

function manifestFixture(id = 'test-app'): Manifest {
  return {
    schemaVersion: 1,
    id,
    name: 'Test App',
    version: '1.0.0',
    artifacts: [
      {
        type: 'app',
        format: 'zip',
        url: 'https://example.com/downloads/' + id + '-1.0.0.zip',
        sha256: 'a'.repeat(64),
        bundleName: 'TestApp.app',
        install: { scope: 'user', dir: '~/Applications', target: 'TestApp.app' },
      },
    ],
  } as Manifest;
}

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

const emptyHome = (): string => mkdtempSync(join(tmpdir(), 'mup-submit-home-'));

function successHandler(calls: Call[]): Handler {
  calls.length = 0;
  return (method, path) => {
    if (method === 'GET' && path === '/contents/manual/manifests/test-app.json') return jsonResponse({ message: 'Not Found' }, 404);
    if (method === 'GET' && path === '/contents/manual/index.json') return jsonResponse({ message: 'Not Found' }, 404);
    if (method === 'GET' && path === '/git/ref/heads/main') return jsonResponse({ object: { sha: 'baseSha' } });
    if (method === 'GET' && path === '/git/ref/heads/manual/test-app') return jsonResponse({ message: 'Not Found' }, 404);
    if (method === 'GET' && path === '/git/commits/baseSha') return jsonResponse({ tree: { sha: 'baseTree' } });
    if (method === 'POST' && path === '/git/blobs') return jsonResponse({ sha: 'blob1' }, 201);
    if (method === 'POST' && path === '/git/trees') return jsonResponse({ sha: 'newTree' }, 201);
    if (method === 'POST' && path === '/git/commits') return jsonResponse({ sha: 'commitSha1' }, 201);
    if (method === 'POST' && path === '/git/refs') return jsonResponse({}, 201);
    if (method === 'POST' && path === '/pulls') return jsonResponse({ number: 1, html_url: 'https://github.com/Melieahs/mup-packages/pull/1' }, 201);
    return undefined;
  };
}

describe('submitManual (dry run and refusals)', () => {
  it('dry run lists the files and branch without network access', async () => {
    const calls: Call[] = [];
    const result = await submitManual(manifestFixture(), { dryRun: true }, fakeDeps(makeFetch(() => undefined, calls), emptyHome()));
    expect(result.dryRun).toBe(true);
    expect(result.branch).toBe('manual/test-app');
    expect(result.base).toBe('main');
    expect(result.files).toEqual([{ path: 'manual/manifests/test-app.json', action: 'create' }]);
    expect(calls).toEqual([]);
  });

  it('refuses to submit without a token and exits 5', async () => {
    const calls: Call[] = [];
    try {
      await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(() => undefined, calls), emptyHome()));
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(MupError);
      expect((error as MupError).code).toBe(EXIT.CANCELLED);
      expect((error as MupError).message).toMatch(/no GitHub token/i);
    }
    expect(calls).toEqual([]);
  });

  it('refuses a real submission without -y and exits 5', async () => {
    const calls: Call[] = [];
    try {
      await submitManual(manifestFixture(), {}, fakeDeps(makeFetch(() => undefined, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(MupError);
      expect((error as MupError).code).toBe(EXIT.CANCELLED);
      expect((error as MupError).message).toMatch(/without -y/i);
    }
    expect(calls).toEqual([]);
  });

  it('never uploads an invalid manifest', async () => {
    const calls: Call[] = [];
    const bad = manifestFixture('Bad-Id');
    try {
      await submitManual(bad, { yes: true }, fakeDeps(makeFetch(() => undefined, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(MupError);
      expect((error as MupError).message).toMatch(/failed validation/i);
    }
    expect(calls).toEqual([]);
  });

  it('resolves the token from credentials.json when the env is empty', async () => {
    const calls: Call[] = [];
    const handler = successHandler(calls);
    const home = emptyHome();
    const creds = join(home, '.mup');
    mkdirSync(creds, { recursive: true });
    writeFileSync(join(creds, 'credentials.json'), JSON.stringify({ github: { token: 'cred-token' } }));
    const result = await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(handler, calls), home));
    expect(result.commitSha).toBe('commitSha1');
    const blobCall = calls.find((c) => c.url.endsWith('/git/blobs'));
    expect((blobCall?.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer cred-token');
  });
});

describe('submitManual (mock GitHub API)', () => {
  it('creates blob, tree, commit, branch and PR in one run', async () => {
    const calls: Call[] = [];
    const handler = successHandler(calls);
    const result = await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(handler, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
    expect(result.dryRun).toBe(false);
    expect(result.commitSha).toBe('commitSha1');
    expect(result.prUrl).toBe('https://github.com/Melieahs/mup-packages/pull/1');
    expect(result.files).toEqual([{ path: 'manual/manifests/test-app.json', action: 'create' }]);
    expect(calls.map((c) => c.method + ' ' + c.url)).toEqual([
      'GET /repos/Melieahs/mup-packages/contents/manual/manifests/test-app.json',
      'GET /repos/Melieahs/mup-packages/git/ref/heads/main',
      'GET /repos/Melieahs/mup-packages/git/ref/heads/manual/test-app',
      'GET /repos/Melieahs/mup-packages/git/commits/baseSha',
      'POST /repos/Melieahs/mup-packages/git/blobs',
      'GET /repos/Melieahs/mup-packages/contents/manual/index.json',
      'POST /repos/Melieahs/mup-packages/git/trees',
      'POST /repos/Melieahs/mup-packages/git/commits',
      'POST /repos/Melieahs/mup-packages/git/refs',
      'POST /repos/Melieahs/mup-packages/pulls',
    ]);
    const refBody = calls[8].body as { ref?: string; sha?: string };
    expect(refBody.ref).toBe('refs/heads/manual/test-app');
    expect(refBody.sha).toBe('commitSha1');
    const treeBody = calls[6].body as { tree?: unknown[] };
    expect(treeBody.tree).toHaveLength(1);
    const pullsBody = calls[9].body as { head?: string; base?: string };
    expect(pullsBody.head).toBe('Melieahs:manual/test-app');
    expect(pullsBody.base).toBe('main');
  });

  it('is idempotent when the manifest is already present', async () => {
    const calls: Call[] = [];
    const handler = successHandler(calls);
    // Rebuild a handler where content matches.
    const content = JSON.stringify(manifestFixture(), null, 2) + '\n';
    const router: Handler = (method, path) => {
      if (method === 'GET' && path === '/contents/manual/manifests/test-app.json') {
        return jsonResponse({ content: b64(content) });
      }
      return handler(method, path);
    };
    const result = await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(router, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
    expect(result.alreadyPresent).toBe(true);
    expect(result.files[0]?.action).toBe('unchanged');
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('rejects a same-id manifest with different content', async () => {
    const calls: Call[] = [];
    const handler = successHandler(calls);
    const content = JSON.stringify(manifestFixture('other'), null, 2) + '\n';
    const router: Handler = (method, path) => {
      if (method === 'GET' && path === '/contents/manual/manifests/test-app.json') {
        return jsonResponse({ content: b64(content) });
      }
      return handler(method, path);
    };
    try {
      await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(router, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(MupError);
      expect((error as MupError).code).toBe(EXIT.RUNTIME);
      expect((error as MupError).message).toMatch(/different content/i);
    }
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('updates manual/index.json in the same commit when it exists on the base branch', async () => {
    const calls: Call[] = [];
    const handler = successHandler(calls);
    const indexJson = JSON.stringify({ schemaVersion: 1, packages: [{ id: 'aaa', name: 'AAA', version: '0.1.0', manifest: 'manifests/aaa.json' }] }, null, 2) + '\n';
    const router: Handler = (method, path) => {
      if (method === 'GET' && path === '/contents/manual/index.json') {
        return jsonResponse({ content: b64(indexJson) });
      }
      return handler(method, path);
    };
    const result = await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(router, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
    const treeBody = calls[7].body as { tree: { path: string }[] };
    expect(treeBody.tree.map((entry) => entry.path).sort()).toEqual(['manual/index.json', 'manual/manifests/test-app.json']);
    expect(result.files).toEqual([
      { path: 'manual/manifests/test-app.json', action: 'create' },
      { path: 'manual/index.json', action: 'update' },
    ]);
    const indexBlob = treeBody.tree.find((entry) => entry.path === 'manual/index.json') as { path: string; content?: string; mode?: string };
    expect(indexBlob).toBeTruthy();
  });

  it('patches the branch ref when the branch already exists', async () => {
    const calls: Call[] = [];
    const handler = successHandler(calls);
    const router: Handler = (method, path) => {
      if (method === 'GET' && path === '/git/ref/heads/manual/test-app') {
        return jsonResponse({ object: { sha: 'branchSha' } });
      }
      if (method === 'GET' && path === '/git/commits/branchSha') {
        return jsonResponse({ tree: { sha: 'branchTree' } });
      }
      if (method === 'PATCH' && path === '/git/refs/heads/manual/test-app') {
        return jsonResponse({});
      }
      return handler(method, path);
    };
    const result = await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(router, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
    expect(result.commitSha).toBe('commitSha1');
    const patch = calls.find((c) => c.method === 'PATCH') as { url: string; body: { sha?: string } };
    expect(patch.url).toBe('/repos/Melieahs/mup-packages/git/refs/heads/manual/test-app');
    expect(patch.body.sha).toBe('commitSha1');
    expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/git/refs'))).toEqual([]);
    expect(result.files[0]?.action).toBe('update');
  });

  it('reuses an existing open PR when creating one conflicts (422)', async () => {
    const calls: Call[] = [];
    const handler = successHandler(calls);
    const router: Handler = (method, path) => {
      if (method === 'POST' && path === '/pulls') return jsonResponse({ message: 'Validation Failed' }, 422);
      if (method === 'GET' && path === '/pulls') {
        return jsonResponse([{ number: 7, html_url: 'https://github.com/Melieahs/mup-packages/pull/7' }]);
      }
      return handler(method, path);
    };
    const result = await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(router, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
    expect(result.prNumber).toBe(7);
    expect(result.prUrl).toBe('https://github.com/Melieahs/mup-packages/pull/7');
  });

  it('maps a missing base branch to exit 3', async () => {
    const calls: Call[] = [];
    const handler = successHandler(calls);
    const router: Handler = (method, path) => {
      if (method === 'GET' && path === '/git/ref/heads/main') return jsonResponse({ message: 'Not Found' }, 404);
      return handler(method, path);
    };
    try {
      await submitManual(manifestFixture(), { yes: true }, fakeDeps(makeFetch(router, calls), emptyHome(), { MUP_GITHUB_TOKEN: 'token-1' }));
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(MupError);
      expect((error as MupError).code).toBe(EXIT.NOT_FOUND);
      expect((error as MupError).message).toMatch(/base branch/i);
    }
  });
});

const SCRIPT = join(REPO_ROOT, 'scripts/merge-manual.mjs');
const DIST_OK = existsSync(join(REPO_ROOT, 'dist/core/index.js'));

describe('scripts/merge-manual.mjs', () => {
  it.skipIf(!DIST_OK)('merges manual manifests over the build result and reports failures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mup-merge-test-'));
    try {
      const source = join(dir, 'source');
      const manual = join(dir, 'manual');
      mkdirSync(join(source, 'manifests'), { recursive: true });
      mkdirSync(join(manual, 'manifests'), { recursive: true });
      const built = JSON.stringify({ schemaVersion: 1, packages: [
        { id: 'hello', name: 'Hello', version: '0.9.0', manifest: 'manifests/hello.json' },
        { id: 'keep', name: 'Keep', version: '1.1.0', manifest: 'manifests/keep.json' },
      ] }, null, 2);
      writeFileSync(join(source, 'index.json'), built);
      const builtHello = { schemaVersion: 1, id: 'hello', name: 'Hello', version: '0.9.0', artifacts: [{ type: 'app', format: 'zip', url: 'https://example.com/hello-0.9.0.zip', sha256: 'a'.repeat(64), bundleName: 'Hello.app', install: { scope: 'user', dir: '~/Applications', target: 'Hello.app' } }] };
      writeFileSync(join(source, 'manifests', 'hello.json'), JSON.stringify(builtHello, null, 2));
      const manualHello = { schemaVersion: 1, id: 'hello', name: 'Hello (manual)', version: '2.0.0', artifacts: [{ type: 'app', format: 'zip', url: 'https://example.com/hello-2.0.0.zip', sha256: 'b'.repeat(64), bundleName: 'Hello.app', install: { scope: 'user', dir: '~/Applications', target: 'Hello.app' } }] };
      writeFileSync(join(manual, 'manifests', 'hello.json'), JSON.stringify(manualHello, null, 2));
      const broken = { schemaVersion: 1, id: 'mismatch-id', name: 'Broken', version: '1.0.0', artifacts: [] };
      writeFileSync(join(manual, 'manifests', 'broken.json'), JSON.stringify(broken, null, 2));
      const newPkg = { schemaVersion: 1, id: 'newpkg', name: 'New Pkg', version: '3.1.0', artifacts: [{ type: 'app', format: 'zip', url: 'https://example.com/newpkg-3.1.0.zip', sha256: 'c'.repeat(64), bundleName: 'NewPkg.app', install: { scope: 'user', dir: '~/Applications', target: 'NewPkg.app' } }] };
      writeFileSync(join(manual, 'manifests', 'newpkg.json'), JSON.stringify(newPkg, null, 2));
      let exitCode = 0;
      try {
        await execFileAsync('node', [SCRIPT, '--source', source, '--manual', manual, '--report', join(dir, 'report.json')]);
      } catch (error) {
        exitCode = (error as NodeJS.ErrnoException).code as number;
      }
      expect(exitCode).toBe(2);
      const mergedHello = JSON.parse(readFileSync(join(source, 'manifests', 'hello.json'), 'utf8'));
      expect(mergedHello.version).toBe('2.0.0');
      expect(mergedHello.name).toBe('Hello (manual)');
      expect(existsSync(join(source, 'manifests', 'newpkg.json'))).toBe(true);
      const index = JSON.parse(readFileSync(join(source, 'index.json'), 'utf8'));
      const ids = index.packages.map((p: { id: string }) => p.id);
      expect(ids).toEqual(['hello', 'keep', 'newpkg']);
      const helloEntry = index.packages.find((p: { id: string }) => p.id === 'hello');
      expect(helloEntry.version).toBe('2.0.0');
      expect(helloEntry.manifest).toBe('manifests/hello.json');
      const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
      expect(report.merged.map((m: { id: string }) => m.id).sort()).toEqual(['hello', 'newpkg']);
      expect(report.skipped).toHaveLength(1);
      expect(report.skipped[0].id).toBe('mismatch-id');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!DIST_OK)('exits 0 on an empty manual directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mup-merge-test-'));
    try {
      const source = join(dir, 'source');
      const manual = join(dir, 'manual');
      mkdirSync(join(source, 'manifests'), { recursive: true });
      mkdirSync(join(manual, 'manifests'), { recursive: true });
      writeFileSync(join(source, 'index.json'), JSON.stringify({ schemaVersion: 1, packages: [] }, null, 2));
      writeFileSync(join(manual, 'manifests', '.gitkeep'), '');
      await execFileAsync('node', [SCRIPT, '--source', source, '--manual', manual]);
      const index = JSON.parse(readFileSync(join(source, 'index.json'), 'utf8'));
      expect(index.packages).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!DIST_OK)('does not write the index when every manual manifest fails validation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mup-merge-test-'));
    try {
      const source = join(dir, 'source');
      const manual = join(dir, 'manual');
      mkdirSync(join(source, 'manifests'), { recursive: true });
      mkdirSync(join(manual, 'manifests'), { recursive: true });
      writeFileSync(join(source, 'index.json'), JSON.stringify({ schemaVersion: 1, packages: [{ id: 'hello', name: 'Hello', version: '0.9.0', manifest: 'manifests/hello.json' }] }, null, 2));
      writeFileSync(join(manual, 'manifests', 'broken.json'), JSON.stringify({ schemaVersion: 1, id: 'mismatch-id', name: 'Broken', version: '1.0.0', artifacts: [] }, null, 2));
      let exitCode = 0;
      try {
        await execFileAsync('node', [SCRIPT, '--source', source, '--manual', manual]);
      } catch (error) {
        exitCode = (error as NodeJS.ErrnoException).code as number;
      }
      expect(exitCode).toBe(2);
      expect(existsSync(join(source, 'manifests', 'broken.json'))).toBe(false);
      const index = JSON.parse(readFileSync(join(source, 'index.json'), 'utf8'));
      expect(index.packages).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
