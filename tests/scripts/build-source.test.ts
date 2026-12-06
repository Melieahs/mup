/**
 * build-source.mjs regression suite (docs/official-source.md).
 *
 * Runs the script as a subprocess so the dist/ converter boundary is
 * exercised end to end: offline generation, idempotent re-runs, --limit,
 * failure isolation and the network mode incl. HEAD format probing.
 *
 * The child is spawned asynchronously (not spawnSync) on purpose: the
 * network-mode fixture servers live in this worker's event loop, which a
 * synchronous spawn would block — the fetch inside the child would then
 * time out waiting for a response that can never be served.
 */

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkManifest } from '../../src/core/manifest.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'build-source.mjs');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'casks');
const FORMAT_HINTS_FILE = path.join(ROOT, 'tests', 'converter', 'fixtures', 'cask-format-overrides.json');
const FIXED_MTIME = new Date('2026-01-01T00:00:00Z').getTime();

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runScript(args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [SCRIPT, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ status: code ?? -1, stdout, stderr }));
  });
}

function tmpDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), 'mup-build-source-' + label + '-'));
}

/** Copy fixtures to a private dir and pin mtimes so fetchedAt is deterministic. */
function stagedFixtures(label: string): string {
  const dir = tmpDir(label);
  for (const name of readdirSync(FIXTURES)) {
    if (!name.endsWith('.json')) continue;
    const target = path.join(dir, name);
    cpSync(path.join(FIXTURES, name), target);
    utimesSync(target, FIXED_MTIME / 1000, FIXED_MTIME / 1000);
  }
  return dir;
}

interface SnapshotEntry { mtimeMs: number; sha256: string }

function snapshot(dir: string): Map<string, SnapshotEntry> {
  const out = new Map<string, SnapshotEntry>();
  const walk = (current: string, prefix: string): void => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name);
      const key = prefix + name;
      if (statSync(full).isDirectory()) {
        walk(full, key + '/');
      } else {
        const stat = statSync(full);
        out.set(key, { mtimeMs: stat.mtimeMs, sha256: createHash('sha256').update(readFileSync(full)).digest('hex') });
      }
    }
  };
  walk(dir, '');
  return out;
}

function readJson(file: string): any {
  return JSON.parse(readFileSync(file, 'utf8'));
}

interface TestServer {
  port: number;
  close(): void;
}

function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void, tlsOptions?: https.ServerOptions): Promise<TestServer> {
  return new Promise((resolve, reject) => {
    const server = tlsOptions === undefined ? http.createServer(handler) : https.createServer(tlsOptions, handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({ port, close: () => server.close() });
    });
  });
}

const CLOSE_SERVERS: (() => void)[] = [];
afterAll(() => {
  for (const close of CLOSE_SERVERS) close();
});

describe('build-source --input (offline)', () => {
  it('produces manifests, index.json and upstream.json with the documented fields', async () => {
    const input = stagedFixtures('offline1');
    const out = tmpDir('offline1-out');
    const run = await runScript(['--input', input, '--output', out, '--arch', 'x86_64', '--macos', '26', '--format-hints', FORMAT_HINTS_FILE]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('total=8');
    expect(run.stdout).toContain('ok=7');
    expect(run.stdout).toContain('skipped=1');
    expect(run.stdout).toContain('failed=0');

    const upstream = readJson(path.join(out, 'upstream.json'));
    expect(typeof upstream.fetchedAt).toBe('string');
    expect(new Date(upstream.fetchedAt).toISOString()).toBe(upstream.fetchedAt);
    expect(upstream.source).toBe(input);
    expect(upstream.tap_git_head).toBeNull();
    expect(upstream.converterVersion).toBe('1.0.0');
    expect(upstream.arch).toBe('x86_64');
    expect(upstream.macos).toBe('26');
    expect(upstream.counts.total).toBe(8);
    expect(upstream.counts.ok).toBe(7);
    expect(upstream.counts.skipped).toBe(1);
    expect(upstream.counts.failed).toBe(0);
    expect(typeof upstream.counts.unsupported).toBe('number');
    expect(Object.keys(upstream.unsupportedByFeature).length).toBeGreaterThan(0);

    const index = readJson(path.join(out, 'index.json'));
    expect(index.schemaVersion).toBe(1);
    expect(index.arch).toBe('x86_64');
    expect(index.generatedAt).toBe(upstream.fetchedAt);
    expect(index.packages.length).toBe(7);
    const ids: string[] = index.packages.map((entry: any) => entry.id);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of index.packages) {
      expect(Object.keys(entry)).toEqual(expect.arrayContaining(['id', 'name', 'version', 'manifest']));
      const manifestFile = path.join(out, entry.manifest);
      expect(existsSync(manifestFile)).toBe(true);
      expect(checkManifest(readJson(manifestFile))).toEqual([]);
    }

    const report = readJson(path.join(out, 'conversion-report.json'));
    expect(report.summary.total).toBe(8);
    expect(report.summary.ok).toBe(7);
    expect(report.summary.skipped).toBe(1);
    expect(report.summary.failed).toBe(0);
    const pkg = report.packages.find((entry: any) => entry.token === 'installer-pkg-sample');
    expect(pkg.status).toBe('skipped');
  });

  it('is idempotent: a second run with the same input writes nothing', async () => {
    const input = stagedFixtures('idem');
    const out = tmpDir('idem-out');
    const args = ['--input', input, '--output', out, '--arch', 'arm64', '--macos', 'sonoma', '--format-hints', FORMAT_HINTS_FILE];
    expect((await runScript(args)).status).toBe(0);
    const before = snapshot(out);
    const second = await runScript(args);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('wrote=nothing-new');
    expect(second.stdout).toContain('probes=0');
    expect(snapshot(out)).toEqual(before);
  });

  it('honors --limit', async () => {
    const input = stagedFixtures('limit');
    const out = tmpDir('limit-out');
    const run = await runScript(['--input', input, '--output', out, '--limit', '3', '--format-hints', FORMAT_HINTS_FILE]);
    expect(run.status).toBe(0);
    const upstream = readJson(path.join(out, 'upstream.json'));
    expect(upstream.counts.total).toBe(3);
    expect(upstream.counts.ok).toBe(3);
    const index = readJson(path.join(out, 'index.json'));
    expect(index.packages.length).toBe(3);
  });

  it('isolates a single failing cask and records the reason', async () => {
    const input = stagedFixtures('isolate');
    // No format hints: the extension-less URL stays unresolvable, which is
    // exactly the failure path the batch must survive.
    writeFileSync(
      path.join(input, 'broken-app.json'),
      JSON.stringify({ token: 'broken-app', version: '1.0', sha256: 'a'.repeat(64), url: 'https://example.invalid/broken', artifacts: [{ app: ['Broken.app'] }] }),
    );
    utimesSync(path.join(input, 'broken-app.json'), FIXED_MTIME / 1000, FIXED_MTIME / 1000);
    const out = tmpDir('isolate-out');
    const run = await runScript(['--input', input, '--output', out]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain('failed: broken-app:');
    expect(run.stderr).toContain('failed: visual-studio-code:');
    const upstream = readJson(path.join(out, 'upstream.json'));
    expect(upstream.counts.total).toBe(9);
    expect(upstream.counts.failed).toBe(2);
    expect(upstream.counts.ok).toBe(6);
    expect(upstream.counts.skipped).toBe(1);
    const report = readJson(path.join(out, 'conversion-report.json'));
    const broken = report.packages.find((entry: any) => entry.token === 'broken-app');
    expect(broken.status).toBe('failed');
    expect(String(broken.reason).startsWith('unknown-format')).toBe(true);
    const index = readJson(path.join(out, 'index.json'));
    expect(index.packages.length).toBe(6);
  });

  it('rejects malformed input JSON with exit code 2', async () => {
    const input = stagedFixtures('badjson');
    writeFileSync(path.join(input, 'zz-broken.json'), '{not json');
    const run = await runScript(['--input', input, '--output', tmpDir('badjson-out')]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('invalid JSON in');
  });

  it('rejects conflicting input modes with a usage error', async () => {
    const run = await runScript(['--input', FIXTURES, '--casks', 'https://example.invalid/cask.json']);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('mutually exclusive');
  });
});

describe('build-source --casks (network)', () => {
  const lastModified = 'Mon, 01 Dec 2025 00:00:00 GMT';
  const casks = [
    JSON.parse(readFileSync(path.join(FIXTURES, 'firefox.json'), 'utf8')),
    JSON.parse(readFileSync(path.join(FIXTURES, 'installer-pkg-sample.json'), 'utf8')),
  ];

  it('fetches the endpoint and derives fetchedAt/etag from the response', async () => {
    const server = await startServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'last-modified': lastModified, etag: '"test-etag-1"' });
      res.end(JSON.stringify(casks));
    });
    CLOSE_SERVERS.push(server.close);
    const out = tmpDir('net1-out');
    const run = await runScript(['--casks', 'http://127.0.0.1:' + server.port + '/casks.json', '--output', out, '--arch', 'x86_64', '--macos', '26']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('probes=0');
    const upstream = readJson(path.join(out, 'upstream.json'));
    expect(upstream.fetchedAt).toBe('2025-12-01T00:00:00.000Z');
    expect(upstream.etag).toBe('"test-etag-1"');
    expect(upstream.lastModified).toBe(lastModified);
    expect(upstream.counts.total).toBe(2);
    expect(upstream.counts.ok).toBe(1);
    expect(upstream.counts.skipped).toBe(1);
    expect(upstream.counts.failed).toBe(0);
    const index = readJson(path.join(out, 'index.json'));
    expect(index.packages.map((entry: any) => entry.id)).toEqual(['firefox']);
  });

  it('probes extension-less artifact URLs with HEAD and recovers the format', async () => {
    const certDir = tmpDir('tls');
    let hasCert = true;
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'pipe' });
    } catch {
      hasCert = false;
    }
    if (!hasCert) return; // openssl unavailable: the offline suite still covers the rest

    const noext = {
      token: 'noext-app',
      version: '2.0.0',
      sha256: 'b'.repeat(64),
      url: '', // filled in below once the port is known
      artifacts: [{ app: ['Noext.app'] }],
    };
    const server = await startServer((req, res) => {
      if (req.url === '/casks.json') {
        noext.url = 'https://127.0.0.1:' + server.port + '/stable';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([noext]));
        return;
      }
      if (req.url === '/stable') {
        res.writeHead(200, { 'content-type': 'application/zip' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    }, { key: readFileSync(path.join(certDir, 'key.pem')), cert: readFileSync(path.join(certDir, 'cert.pem')) });
    CLOSE_SERVERS.push(server.close);
    const out = tmpDir('tls-out');
    const run = await runScript(
      ['--casks', 'https://127.0.0.1:' + server.port + '/casks.json', '--output', out, '--arch', 'x86_64', '--macos', '26'],
      // Test-only: trust the locally generated self-signed cert via the Node
      // CA injection point (NODE_TLS_REJECT_UNAUTHORIZED kept as a fallback
      // for runtimes where undici reads it instead).
      { NODE_EXTRA_CA_CERTS: path.join(certDir, 'cert.pem'), NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('probes=1');
    const index = readJson(path.join(out, 'index.json'));
    expect(index.packages.map((entry: any) => entry.id)).toEqual(['noext-app']);
    expect(index.packages[0].download).toEqual({ format: 'zip' });
  });

  it('fails with exit code 3 on HTTP errors', async () => {
    const server = await startServer((req, res) => {
      res.writeHead(404);
      res.end();
    });
    CLOSE_SERVERS.push(server.close);
    const run = await runScript(['--casks', 'http://127.0.0.1:' + server.port + '/casks.json', '--output', tmpDir('net404-out')]);
    expect(run.status).toBe(3);
    expect(run.stderr).toContain('upstream returned HTTP 404');
  });
});
