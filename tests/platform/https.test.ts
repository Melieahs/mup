/**
 * F9: local loopback https download + install cases (A57) and the
 * https->http downgrade refusal. Only this test process disables certificate
 * verification; production download code verifies normally.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireArtifact, verifySha256 } from '../../src/platform/download.js';
import { installPackage } from '../../src/platform/install.js';
import { getInstalled, loadState } from '../../src/core/state.js';
import { MupError } from '../../src/core/errors.js';
import { startHttpsServer } from '../harness/https-server.js';
import type { HttpsServerHandle } from '../harness/https-server.js';
import { manifestFor, sandbox, sha256File } from './helpers.js';
import type { Sandbox } from './helpers.js';

const NATIVE_BASIC = fileURLToPath(new URL('../fixtures/native-basic/', import.meta.url));
const ZIP = path.join(NATIVE_BASIC, 'HelloZip.zip');
const ZIP_SHA = sha256File(ZIP);
const previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
const boxes: Sandbox[] = [];
const scratchDirs: string[] = [];
let server: HttpsServerHandle;
let slowPort = 0;
let closeSlow: () => Promise<void> = async () => undefined;

/** /slow streams one byte every 150ms; /stall sends one byte and holds the socket. */
async function startSlowServer(): Promise<void> {
  const cert = readFileSync(fileURLToPath(new URL('../fixtures/https/cert.pem', import.meta.url)));
  const key = readFileSync(fileURLToPath(new URL('../fixtures/https/key.pem', import.meta.url)));
  const slow = createServer({ cert, key }, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': '10' });
    if (req.url === '/slow') {
      let sent = 0;
      const timer = setInterval(() => {
        if (sent >= 10) {
          clearInterval(timer);
          res.end();
          return;
        }
        sent += 1;
        res.write('x');
      }, 150);
      req.on('close', () => clearInterval(timer));
      return;
    }
    res.write('x'); // /stall: never finishes on its own
  });
  await new Promise<void>((resolve, reject) => {
    slow.once('error', reject);
    slow.listen(0, '127.0.0.1', () => {
      const address = slow.address();
      if (address !== null && typeof address === 'object') slowPort = address.port;
      resolve();
    });
  });
  closeSlow = () =>
    new Promise<void>((resolve) => {
      slow.closeAllConnections();
      slow.close(() => resolve());
    });
}

function scratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mup-https-'));
  scratchDirs.push(dir);
  return dir;
}

function helloZipArtifact() {
  return {
    type: 'app' as const,
    format: 'zip' as const,
    url: server.baseUrl + '/HelloZip.zip',
    sha256: ZIP_SHA,
    bundleId: 'com.example.hellozip',
    bundleName: 'HelloZip.app',
    install: { scope: 'user' as const, dir: '~/Applications' },
  };
}

function codeOf(err: unknown): number {
  return err instanceof MupError ? err.code : -1;
}

beforeAll(async () => {
  // Test process only: the harness certificate is self-signed.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  server = await startHttpsServer({ root: NATIVE_BASIC, port: 0 });
  await startSlowServer();
});

afterAll(async () => {
  if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
  await server.close();
  await closeSlow();
});

afterEach(() => {
  for (const box of boxes.splice(0)) box.cleanup();
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('https artifacts (F9)', () => {
  it('downloads over https and verifies the artifact sha256', async () => {
    const dest = path.join(scratch(), 'HelloZip.zip');
    await acquireArtifact(server.baseUrl + '/HelloZip.zip', dest, { id: 'https-zip' });
    expect(sha256File(dest)).toBe(ZIP_SHA);
    await expect(verifySha256(dest, ZIP_SHA, { id: 'https-zip' })).resolves.toBe(ZIP_SHA);
  });

  it('installs an app from an https artifact (A57)', async () => {
    const box = sandbox();
    boxes.push(box);
    const artifact = helloZipArtifact();
    const outcome = await installPackage({
      id: 'https-zip',
      version: '1.0.0',
      source: 'local',
      manifest: manifestFor('1.0.0', [artifact]),
      artifact,
      artifactIndex: 0,
      targetDir: box.installDir,
      targetPath: box.target('HelloZip'),
      root: box.root,
    });
    expect(outcome.path).toBe(box.target('HelloZip'));
    expect(existsSync(box.target('HelloZip'))).toBe(true);
    const record = getInstalled(loadState(box.root), 'https-zip');
    expect(record?.sha256).toBe(ZIP_SHA);
    expect(record?.signature).toBeDefined();
  });

  it('refuses an https -> http downgrade redirect with exit code 7', async () => {
    const dest = path.join(scratch(), 'downgrade.zip');
    const err = await acquireArtifact(server.baseUrl + '/redirect-to-http', dest, { id: 'http-zip' }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MupError);
    expect(codeOf(err)).toBe(7);
    expect((err as MupError).message).toContain('insecure redirect');
    expect(existsSync(dest)).toBe(false);
  });

  it('allows a slow but steady download to outlast the timeout window', async () => {
    const dest = path.join(scratch(), 'slow.bin');
    const started = Date.now();
    await acquireArtifact('https://127.0.0.1:' + String(slowPort) + '/slow', dest, { id: 'slow', timeoutMs: 500 });
    expect(existsSync(dest)).toBe(true);
    expect(statSync(dest).size).toBe(10);
    // Total transfer (~1.5s) deliberately exceeds timeoutMs=500: only gaps count.
    expect(Date.now() - started).toBeGreaterThanOrEqual(1200);
  });

  it('fails with code 4 when the body stalls (idle timeout)', async () => {
    const dest = path.join(scratch(), 'stall.bin');
    const err = await acquireArtifact('https://127.0.0.1:' + String(slowPort) + '/stall', dest, {
      id: 'stall',
      timeoutMs: 400,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MupError);
    expect(codeOf(err)).toBe(4);
    expect((err as MupError).message).toContain('no data for');
    expect(existsSync(dest)).toBe(false);
  });

  it('maps a 404 response to a VERIFY error (4)', async () => {
    const dest = path.join(scratch(), 'missing.zip');
    const err = await acquireArtifact(server.baseUrl + '/missing.zip', dest, { id: 'ghost' }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MupError);
    expect(codeOf(err)).toBe(4);
  });
});
