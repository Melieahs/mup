/**
 * F9: local loopback https download + install cases (A57) and the
 * https->http downgrade refusal. Only this test process disables certificate
 * verification; production download code verifies normally.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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
});

afterAll(async () => {
  if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
  await server.close();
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

  it('maps a 404 response to a VERIFY error (4)', async () => {
    const dest = path.join(scratch(), 'missing.zip');
    const err = await acquireArtifact(server.baseUrl + '/missing.zip', dest, { id: 'ghost' }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MupError);
    expect(codeOf(err)).toBe(4);
  });
});
