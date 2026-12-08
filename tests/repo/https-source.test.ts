/**
 * HTTPS native sources: repo add <url> and update over https.
 *
 * The tests use a throwaway https server (self-signed fixture certificate from
 * tests/fixtures/https) so the requirements section 7.3 cases are reproducible
 * without network access: successful sync, a single missing manifest, a failed
 * index request that keeps the previous copy, conditional requests, plain-http
 * rejection, unsafe index paths, response-size limits, timeouts and the
 * four-request manifest concurrency cap.
 */

import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:https';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT, MupError } from '../../src/core/errors.js';
import { loadConfig } from '../../src/core/config.js';
import { rootPaths } from '../../src/core/paths.js';
import { deriveRepoName, fetchManifestTexts, fetchRepoIndex, normalizeRepoUrl, parseRepoIndex } from '../../src/repo/http-source.js';
import { normalizeRepoSourcePath, repoAdd, repoList } from '../../src/repo/manage.js';
import { syncRepo } from '../../src/repo/sync.js';
import { ensureRemoteManifest } from '../../src/repo/lazy-manifest.js';
import { PROJECT_ROOT, cliSandbox, runMup } from '../cli/helpers.js';

interface TestServer {
  baseUrl: string;
  readonly maxInFlight: number;
  readonly requestPaths: string[];
  close(): Promise<void>;
}

function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<TestServer> {
  const keyFile = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'https', 'key.pem');
  const certFile = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'https', 'cert.pem');
  const stats = { active: 0, max: 0, paths: [] as string[] };
  const server = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
    stats.paths.push(req.url ?? '/');
    stats.active += 1;
    if (stats.active > stats.max) stats.max = stats.active;
    res.on('close', () => {
      stats.active -= 1;
    });
    handler(req, res);
  });
  return new Promise<TestServer>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('test server did not get a port'));
        return;
      }
      resolve({
        baseUrl: 'https://127.0.0.1:' + String(address.port),
        get maxInFlight(): number {
          return stats.max;
        },
        get requestPaths(): string[] {
          return stats.paths;
        },
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

/** Serve a directory; index.json answers 304 when the etag matches. */
function staticHandler(rootDir: string, etag?: string): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'https://local').pathname);
    const filePath = path.resolve(rootDir, '.' + pathname);
    if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('forbidden');
      return;
    }
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    const body = readFileSync(filePath);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'content-length': String(body.length),
    };
    if (etag !== undefined && pathname.endsWith('/index.json')) {
      headers.etag = etag;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag });
        res.end();
        return;
      }
    }
    res.writeHead(200, headers);
    res.end(body);
  };
}

function manifestFor(id: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id,
    name: 'Fixture ' + id,
    version: '1.0.0',
    description: 'fixture package ' + id,
    artifacts: [
      {
        type: 'app',
        format: 'zip',
        url: 'https://example.invalid/' + id + '.zip',
        sha256: 'a'.repeat(64),
        bundleName: id + '.app',
        install: { scope: 'user', dir: '~/Applications' },
      },
    ],
  };
}

function writeSource(sourceDir: string, ids: string[]): void {
  mkdirSync(path.join(sourceDir, 'manifests'), { recursive: true });
  const packages = ids.map((id) => {
    writeFileSync(path.join(sourceDir, 'manifests', id + '.json'), JSON.stringify(manifestFor(id), null, 2));
    return { id, name: 'Fixture ' + id, version: '1.0.0', manifest: 'manifests/' + id + '.json' };
  });
  writeFileSync(path.join(sourceDir, 'index.json'), JSON.stringify({ schemaVersion: 1, packages }, null, 2));
}

function errorCode(fn: () => unknown): number {
  try {
    fn();
  } catch (err) {
    if (err instanceof MupError) return err.code;
    throw err;
  }
  throw new Error('expected the call to throw');
}

function tempRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'mup-https-root-'));
}

interface AsyncRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run the CLI without blocking this process's event loop: the https fixture
 * server runs in this process, so a synchronous spawn would starve it and every
 * request would time out.
 */
function runMupAsync(args: string[], env: NodeJS.ProcessEnv): Promise<AsyncRunResult> {
  const entry = path.join(PROJECT_ROOT, 'dist', 'index.js');
  return new Promise<AsyncRunResult>((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}

let fixtureRoot = '';
let fixtureServer: TestServer | null = null;

beforeAll(async () => {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  fixtureRoot = mkdtempSync(path.join(tmpdir(), 'mup-https-fixture-'));
  writeSource(path.join(fixtureRoot, 'sub', 'mup-packages', 'main', 'source'), ['fixture-a', 'fixture-b']);
  fixtureServer = await startServer(staticHandler(fixtureRoot, 'W/"fixture-v1"'));
});

afterAll(async () => {
  if (fixtureServer !== null) await fixtureServer.close();
  if (fixtureRoot !== '') rmSync(fixtureRoot, { recursive: true, force: true });
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
});

describe('https source helpers', () => {
  it('derives a stable repository name from the source URL', () => {
    expect(deriveRepoName('https://github.com/Melieahs/mup-packages/main/source')).toBe('mup-packages');
    expect(deriveRepoName('https://example.com/repo/')).toBe('repo');
    expect(deriveRepoName('https://example.com/My_Repo.git')).toBe('my_repo-git');
    expect(normalizeRepoUrl('https://example.com/repo/')).toBe('https://example.com/repo');
    expect(normalizeRepoSourcePath('https://example.com/repo/')).toBe('https://example.com/repo');
  });

  it('rejects plain http with 7 and malformed URLs with 2', () => {
    expect(errorCode(() => normalizeRepoUrl('http://example.com/r'))).toBe(EXIT.UNSUPPORTED);
    expect(errorCode(() => normalizeRepoUrl('ftp://example.com/r'))).toBe(EXIT.USAGE);
    expect(errorCode(() => normalizeRepoUrl('not a url'))).toBe(EXIT.USAGE);
    expect(errorCode(() => normalizeRepoUrl('https://user:pw@example.com/r'))).toBe(EXIT.USAGE);
  });

  it('rejects unsafe manifest paths inside index.json', () => {
    const base = 'https://example.com/repo';
    const bad = (manifest: string): string =>
      JSON.stringify({ schemaVersion: 1, packages: [{ id: 'a', name: 'A', version: '1.0.0', manifest }] });
    expect(errorCode(() => parseRepoIndex(bad('../escape.json'), base))).toBe(EXIT.RUNTIME);
    expect(errorCode(() => parseRepoIndex(bad('/etc/passwd'), base))).toBe(EXIT.RUNTIME);
    expect(errorCode(() => parseRepoIndex(bad('manifests/./../../x.json'), base))).toBe(EXIT.RUNTIME);
    expect(() => parseRepoIndex(bad('manifests/x.json'), base)).not.toThrow();
    const badId = JSON.stringify({
      schemaVersion: 1,
      packages: [{ id: '../x', name: 'A', version: '1.0.0', manifest: 'manifests/x.json' }],
    });
    expect(errorCode(() => parseRepoIndex(badId, base))).toBe(EXIT.RUNTIME);
  });
});

describe('https sync', () => {
  it('registers an https source, syncs its manifests and revalidates with an etag', async () => {
    const root = tempRoot();
    try {
      const url = fixtureServer!.baseUrl + '/sub/mup-packages/main/source';
      const entry = repoAdd(root, { name: 'mup-packages', path: url });
      expect(entry.kind).toBe('native');
      expect(entry.path).toBe(url);
      const { config } = loadConfig(root);
      expect(config.repos[0].path).toBe(url);

      const first = await syncRepo(root, entry);
      expect(first.meta.state).toBe('ok');
      expect(first.packages).toBe(2);
      expect(first.skipped).toEqual([]);
      const repoDir = path.join(rootPaths(root).reposDir, 'mup-packages');
      expect(existsSync(path.join(repoDir, 'index.json'))).toBe(true);
      // P0 large-source behavior: update syncs only the index. A full manifest
      // pull would be thousands of requests for the official source, so each
      // manifest is fetched on first use instead.
      expect(existsSync(path.join(repoDir, 'manifests', 'fixture-a.json'))).toBe(false);
      const repoIndex = JSON.parse(readFileSync(path.join(repoDir, 'index.json'), 'utf8')) as {
        packages: { id: string }[];
      };
      expect(repoIndex.packages.map((entry) => entry.id)).toEqual(['fixture-a', 'fixture-b']);

      const listed = repoList(root).repos;
      expect(listed[0].state).toBe('ok');
      expect(listed[0].lastSyncedAt).not.toBeNull();

      // Establish a cached manifest, then emulate an upstream content fix with an
      // unchanged index (304): the cache must be dropped so the next lazy fetch
      // sees the corrected manifest.
      const cachedPath = path.join(repoDir, 'manifests', 'fixture-a.json');
      await ensureRemoteManifest(url, 'fixture-a', cachedPath);
      expect(existsSync(cachedPath)).toBe(true);

      const second = await syncRepo(root, entry);
      expect(second.notModified).toBe(true);
      expect(second.packages).toBe(2);
      expect(second.meta.state).toBe('ok');
      expect(existsSync(cachedPath)).toBe(false);

      const cached = await ensureRemoteManifest(url, 'fixture-a', cachedPath);
      expect(existsSync(cached)).toBe(true);
      expect((JSON.parse(readFileSync(cached, 'utf8')) as { id?: string }).id).toBe('fixture-a');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps a missing manifest in the index and fails its lazy fetch', async () => {
    const sourceRoot = mkdtempSync(path.join(tmpdir(), 'mup-https-partial-'));
    const sourceDir = path.join(sourceRoot, 'source');
    writeSource(sourceDir, ['only-a']);
    const indexPath = path.join(sourceDir, 'index.json');
    const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as { packages: unknown[] };
    parsed.packages.push({ id: 'missing', name: 'Missing', version: '1.0.0', manifest: 'manifests/missing.json' });
    writeFileSync(indexPath, JSON.stringify(parsed, null, 2));
    const server = await startServer(staticHandler(sourceRoot));
    const root = tempRoot();
    try {
      const result = await syncRepo(root, {
        name: 'partial',
        kind: 'native',
        path: server.baseUrl + '/source',
        priority: 100,
        enabled: true,
      });
      // update no longer validates every manifest; the index entry is kept and
      // the failure surfaces when the manifest is actually needed.
      expect(result.meta.state).toBe('ok');
      expect(result.packages).toBe(2);
      expect(result.skipped).toEqual([]);
      const cached = path.join(rootPaths(root).reposDir, 'partial', 'manifests', 'missing.json');
      await expect(ensureRemoteManifest(server.baseUrl + '/source', 'missing', cached)).rejects.toMatchObject({
        code: EXIT.VERIFY,
      });
    } finally {
      await server.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(sourceRoot, { recursive: true, force: true });
    }
  });

  it('keeps the previous index when the index request fails', async () => {
    const failing = await startServer((_req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('boom');
    });
    const root = tempRoot();
    try {
      const entry = { name: 'broken', kind: 'native' as const, path: failing.baseUrl + '/source' };
      const repoDir = path.join(rootPaths(root).reposDir, 'broken');
      mkdirSync(path.join(repoDir, 'manifests'), { recursive: true });
      const oldIndex = JSON.stringify({ schemaVersion: 1, packages: [{ id: 'old', name: 'Old', version: '1.0.0', manifest: 'manifests/old.json' }] });
      writeFileSync(path.join(repoDir, 'index.json'), oldIndex);
      const result = await syncRepo(root, entry);
      expect(result.meta.state).toBe('error');
      expect(result.packages).toBe(0);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('500');
      expect(readFileSync(path.join(repoDir, 'index.json'), 'utf8')).toBe(oldIndex);
      const meta = JSON.parse(readFileSync(path.join(repoDir, 'repo.json'), 'utf8')) as { state: string; error?: string };
      expect(meta.state).toBe('error');
      expect(typeof meta.error).toBe('string');
    } finally {
      await failing.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects plain http without writing config.json', () => {
    const root = tempRoot();
    try {
      expect(errorCode(() => repoAdd(root, { name: 'insecure', path: 'http://example.com/repo' }))).toBe(EXIT.UNSUPPORTED);
      expect(existsSync(rootPaths(root).configFile)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects an oversized index response with 4', async () => {
    const big = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(9 * 1024 * 1024) });
      res.end();
    });
    try {
      await expect(fetchRepoIndex(big.baseUrl)).rejects.toMatchObject({ code: EXIT.VERIFY });
    } finally {
      await big.close();
    }
  });

  it('caps manifest concurrency at four', async () => {
    const sourceRoot = mkdtempSync(path.join(tmpdir(), 'mup-https-conc-'));
    const ids = Array.from({ length: 8 }, (_value, index) => 'pkg-' + String(index));
    writeSource(path.join(sourceRoot, 'source'), ids);
    const serve = staticHandler(sourceRoot);
    const slow = await startServer((req, res) => {
      const isIndex = (req.url ?? '').endsWith('/index.json');
      setTimeout(() => serve(req, res), isIndex ? 0 : 40);
    });
    try {
      const entries = ids.map((id) => ({ id, name: id, version: '1.0.0', manifest: 'manifests/' + id + '.json' }));
      const fetched = await fetchManifestTexts(slow.baseUrl + '/source', entries, { concurrency: 4 });
      expect(fetched.texts.size).toBe(8);
      expect(slow.maxInFlight).toBeGreaterThanOrEqual(2);
      expect(slow.maxInFlight).toBeLessThanOrEqual(4);
    } finally {
      await slow.close();
      rmSync(sourceRoot, { recursive: true, force: true });
    }
  });

  it('times out a hanging index request with 4', async () => {
    const hung = await startServer(() => {
      /* intentionally never responds */
    });
    try {
      await expect(fetchRepoIndex(hung.baseUrl, { timeoutMs: 80 })).rejects.toMatchObject({
        code: EXIT.VERIFY,
      });
    } finally {
      await hung.close();
    }
  });
});

describe('repo add <url> (CLI)', () => {
  it('derives the name, syncs and lists the source as https', async () => {
    const box = cliSandbox();
    try {
      const url = fixtureServer!.baseUrl + '/sub/mup-packages/main/source';
      const added = await runMupAsync(['repo', 'add', url], {
        ...box.env,
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      });
      expect(added.status).toBe(0);
      expect(added.stdout).toContain('Added repository mup-packages');

      const listed = await runMupAsync(['repo', 'list'], box.env);
      expect(listed.status).toBe(0);
      expect(listed.stdout).toContain('mup-packages');
      expect(listed.stdout).toContain('https');

      const searched = await runMupAsync(['search', 'fixture'], box.env);
      expect(searched.status).toBe(0);
      expect(searched.stdout).toContain('fixture-a');
      expect(searched.stdout).toContain('fixture-b');
    } finally {
      box.cleanup();
    }
  });

  it('accepts a custom name and refreshes through update', async () => {
    const box = cliSandbox();
    const tlsEnv = { ...box.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' };
    try {
      const url = fixtureServer!.baseUrl + '/sub/mup-packages/main/source';
      const added = await runMupAsync(['repo', 'add', url, '--name', 'custom-src'], tlsEnv);
      expect(added.status).toBe(0);
      expect(added.stdout).toContain('Added repository custom-src');

      rmSync(path.join(box.root, 'repos', 'custom-src'), { recursive: true, force: true });
      const updated = await runMupAsync(['update'], tlsEnv);
      expect(updated.status).toBe(0);
      expect(updated.stdout).toContain('custom-src');

      const searched = await runMupAsync(['search', 'fixture'], box.env);
      expect(searched.status).toBe(0);
      expect(searched.stdout).toContain('fixture-a');
    } finally {
      box.cleanup();
    }
  });
});
