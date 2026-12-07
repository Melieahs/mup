import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ENTRY, PROJECT_ROOT, sha256File, cliSandbox, makeNativeRepo, runMup } from './helpers.js';
import type { CliSandbox, NativeRepo, RunResult } from './helpers.js';

/**
 * Plain-HTTP artifacts: the manifest itself stays in a trusted (local) source;
 * the artifact is fetched over http from a throwaway server in this process.
 * The child is spawned asynchronously because the parent's event loop must keep
 * serving the artifact while the CLI runs (a spawnSync child would deadlock).
 */
let sb: CliSandbox;
let repo: NativeRepo;
let server: Server;

/** Async variant of runMup so this process can serve the http artifact. */
function runAsync(args: string[], input?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [ENTRY, ...args], {
      env: sb.env,
      cwd: PROJECT_ROOT,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (stdout += chunk));
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    child.on('close', (status: number | null) => {
      let json: unknown = null;
      const trimmed = stdout.trim();
      if (trimmed.startsWith('{')) {
        try {
          json = JSON.parse(trimmed);
        } catch {
          json = null;
        }
      }
      resolve({ status, stdout, stderr, json });
    });
    // 'n' or 'y' plus newline; empty input closes stdin (EOF).
    child.stdin.end(input === undefined ? '' : input);
  });
}

beforeEach(async () => {
  sb = cliSandbox();
  repo = makeNativeRepo({ id: 'hello-http', bundleName: 'Hello.app' });
  server = createServer((req, res) => {
    if (req.url !== undefined && req.url.endsWith('.zip')) {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(readFileSync(repo.artifactPath));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const manifest = JSON.parse(readFileSync(repo.manifestPath, 'utf8')) as {
    artifacts: Array<{ url: string; sha256: string }>;
  };
  manifest.artifacts[0].url = 'http://127.0.0.1:' + String(port) + '/artifacts/hello-1.0.0.zip';
  manifest.artifacts[0].sha256 = sha256File(repo.artifactPath);
  writeFileSync(repo.manifestPath, JSON.stringify(manifest, null, 2) + String.fromCharCode(10));
  const added = runMup(['repo', 'add', 'local', '--path', repo.sourcePath], { env: sb.env });
  if (added.status !== 0) throw new Error('fixture repo setup failed: ' + added.stderr);
  const updated = runMup(['update'], { env: sb.env });
  if (updated.status !== 0) throw new Error('fixture update failed: ' + updated.stderr);
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
  repo.cleanup();
  sb.cleanup();
});

function appPath(): string {
  return path.join(sb.installDir, 'Hello.app');
}

describe('plain http artifacts', () => {
  it('installs after -y (yes is the opt-in) and warns about the transport', async () => {
    const result = await runAsync(['install', 'hello-http', '-y']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('downloads over plain HTTP (confirmed at install time)');
    expect(result.stderr).toContain('sha256');
    expect(existsSync(appPath())).toBe(true);
  }, 60_000);

  it('installs when the interactive prompt is answered y', async () => {
    const result = await runAsync(['install', 'hello-http'], 'y' + String.fromCharCode(10));
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('Note: these artifacts are downloaded over plain HTTP');
    expect(existsSync(appPath())).toBe(true);
  }, 60_000);

  it('aborts with 5 when the prompt is answered n', async () => {
    const result = await runAsync(['install', 'hello-http'], 'n' + String.fromCharCode(10));
    expect(result.status).toBe(5);
    expect(result.stderr).toContain('Aborted');
    expect(existsSync(appPath())).toBe(false);
  }, 60_000);

  it('aborts with 5 on EOF (closed stdin) instead of fetching over http', async () => {
    const result = await runAsync(['install', 'hello-http'], '');
    expect(result.status).toBe(5);
    expect(existsSync(appPath())).toBe(false);
  }, 60_000);

  it('mentions the plain http transport on a dry run', async () => {
    const result = await runAsync(['install', 'hello-http', '-y', '--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('would be downloaded over plain HTTP');
    expect(existsSync(appPath())).toBe(false);
  }, 60_000);

  it('shows an http package without failing validation', async () => {
    const result = await runAsync(['show', 'hello-http']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('hello-http');
  }, 60_000);
});
