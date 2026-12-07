/**
 * t40: the https download path sends manifest artifact.headers and the
 * file:// path ignores them. Only this test process disables certificate
 * verification (same policy as https.test.ts).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { acquireArtifact } from '../../src/platform/download.js';

const previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
const scratchDirs: string[] = [];

interface CapturedRequest {
  headers: Record<string, string | string[] | undefined>;
  url: string;
}

let server: ReturnType<typeof createServer> | null = null;
let port = 0;
const requests: CapturedRequest[] = [];

const CERT = readFileSync(fileURLToPath(new URL('../fixtures/https/cert.pem', import.meta.url)));
const KEY = readFileSync(fileURLToPath(new URL('../fixtures/https/key.pem', import.meta.url)));

beforeAll(async () => {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  server = createServer({ cert: CERT, key: KEY }, (req: IncomingMessage, res: ServerResponse) => {
    requests.push({ headers: req.headers, url: req.url ?? '/' });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end('payload');
  });
  await new Promise<void>((resolve, reject) => {
    server?.once('error', reject);
    server?.listen(0, '127.0.0.1', () => {
      const address = server?.address();
      if (address !== null && typeof address === 'object') port = address.port;
      resolve();
    });
  });
});

afterAll(async () => {
  if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = null;
});

function scratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mup-dlhdr-'));
  scratchDirs.push(dir);
  return dir;
}

describe('download headers (t40)', () => {
  it('sends user-agent and referer from the artifact on https downloads', async () => {
    const dir = scratch();
    const dest = path.join(dir, 'out.dmg');
    await acquireArtifact('https://127.0.0.1:' + String(port) + '/AirBuddy.dmg', dest, {
      id: 'airbuddy',
      headers: {
        'user-agent': 'mup-test-agent/1.0',
        referer: 'https://airbuddy.app',
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['user-agent']).toBe('mup-test-agent/1.0');
    expect(requests[0].headers.referer).toBe('https://airbuddy.app');
  });

  it('re-sends the headers when following a https redirect', async () => {
    const dir = scratch();
    requests.length = 0;
    const redirect = createServer({ cert: CERT, key: KEY }, (req, res) => {
      requests.push({ headers: req.headers, url: req.url ?? '/' });
      if ((req.url ?? '').startsWith('/hop1')) {
        res.writeHead(302, { Location: 'https://127.0.0.1:' + String(port) + '/final.dmg' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end('redirected');
    });
    await new Promise<void>((resolve) => redirect.listen(0, '127.0.0.1', () => resolve()));
    const redirectAddress = redirect.address();
    const redirectPort = typeof redirectAddress === 'object' && redirectAddress !== null ? redirectAddress.port : 0;
    try {
      const dest = path.join(dir, 'hop.dmg');
      await acquireArtifact('https://127.0.0.1:' + String(redirectPort) + '/hop1.dmg', dest, {
        id: 'hop',
        headers: { 'user-agent': 'mup-test-agent/2.0', referer: 'https://example.com' },
      });
      expect(requests).toHaveLength(2);
      for (const captured of requests) {
        expect(captured.headers['user-agent']).toBe('mup-test-agent/2.0');
        expect(captured.headers.referer).toBe('https://example.com');
      }
    } finally {
      redirect.closeAllConnections();
      await new Promise<void>((resolve) => redirect.close(() => resolve()));
    }
  });

  it('ignores headers on file:// acquisition', async () => {
    const dir = scratch();
    const src = path.join(dir, 'a.dmg');
    writeFileSync(src, 'local payload');
    const dest = path.join(dir, 'out.dmg');
    const staged = await acquireArtifact(pathToFileURL(src).href, dest, {
      id: 'local',
      headers: { 'user-agent': 'mup-test-agent/3.0' },
    });
    expect(staged).toBe(dest);
    expect(readFileSync(dest, 'utf8')).toBe('local payload');
  });

  it('downloads fine without headers when the manifest has none', async () => {
    const dir = scratch();
    requests.length = 0;
    const dest = path.join(dir, 'plain.dmg');
    await acquireArtifact('https://127.0.0.1:' + String(port) + '/plain.dmg', dest, { id: 'plain' });
    expect(readFileSync(dest, 'utf8')).toBe('payload');
    // No artifact header was injected; whatever UA the runtime sends by default
    // must not be the manifest-derived one.
    const agent = requests[0].headers['user-agent'];
    expect(typeof agent === 'string' ? agent : '').not.toContain('mup-test-agent');
  });
});
