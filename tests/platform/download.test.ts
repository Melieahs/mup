import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireArtifact, verifySha256 } from '../../src/platform/download.js';
import { MupError } from '../../src/core/errors.js';
import { sha256File } from './helpers.js';

const created: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mup-dl-'));
  created.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('download', () => {
  it('copies a file:// artifact and returns its sha256', async () => {
    const dir = scratch();
    const src = path.join(dir, 'a.zip');
    writeFileSync(src, 'payload');
    const dest = path.join(dir, 'cache', 'a.zip');
    mkdirSync(path.dirname(dest), { recursive: true });
    const staged = await acquireArtifact(pathToFileURL(src).href, dest, { id: 'demo' });
    expect(staged).toBe(dest);
    expect(existsSync(dest)).toBe(true);
    const digest = await verifySha256(dest, undefined, { id: 'demo' });
    expect(digest).toBe(sha256File(src));
  });

  it('rejects a sha256 mismatch with code 4 and keeps the downloaded file', async () => {
    const dir = scratch();
    const src = path.join(dir, 'a.zip');
    writeFileSync(src, 'payload');
    const dest = path.join(dir, 'a.zip');
    await acquireArtifact(pathToFileURL(src).href, dest, { id: 'demo' });
    const err = await verifySha256(dest, '0'.repeat(64), { id: 'demo' }).catch((e) => e);
    expect(err).toBeInstanceOf(MupError);
    expect(err.code).toBe(4);
    expect(err.message).toContain('SHA-256 mismatch for demo');
    expect(err.reason).toContain('expected');
    expect(existsSync(dest)).toBe(true);
  });

  it('accepts a matching sha256', async () => {
    const dir = scratch();
    const src = path.join(dir, 'a.zip');
    writeFileSync(src, 'payload');
    const digest = sha256File(src);
    const ok = await verifySha256(src, digest, { id: 'demo' });
    expect(ok).toBe(digest);
  });

  it('refuses plain http with exit code 7', async () => {
    const dir = scratch();
    const err = await acquireArtifact('http://example.com/x.zip', path.join(dir, 'x.zip'), { id: 'demo' }).catch((e) => e);
    expect(err).toBeInstanceOf(MupError);
    expect(err.code).toBe(7);
  });

  it('downloads a plain http artifact when allowHttp is set', async () => {
    const dir = scratch();
    const payload = Buffer.from('http payload');
    const server = createServer((req, res) => {
      if (req.url === '/a.zip') {
        res.writeHead(200, { 'content-length': String(payload.length), 'content-type': 'application/zip' });
        res.end(payload);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const dest = path.join(dir, 'a.zip');
      const staged = await acquireArtifact('http://127.0.0.1:' + port + '/a.zip', dest, { id: 'demo', allowHttp: true });
      expect(staged).toBe(dest);
      expect(readFileSync(dest, 'utf8')).toBe('http payload');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('reports a missing file:// artifact with code 4', async () => {
    const dir = scratch();
    const missing = pathToFileURL(path.join(dir, 'nope.zip')).href;
    const err = await acquireArtifact(missing, path.join(dir, 'out.zip'), { id: 'demo' }).catch((e) => e);
    expect(err).toBeInstanceOf(MupError);
    expect(err.code).toBe(4);
  });
});
