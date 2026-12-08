import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkManifest } from '../../src/core/manifest.js';
import { sha256File } from '../../src/platform/fsx.js';
import { runGenerator } from '../../src/generator/cli.js';
import { FIXED_NOW, capture, deps, sandbox } from './helpers.js';
import { startHttpsServer } from '../harness/https-server.js';
import type { HttpsServerHandle } from '../harness/https-server.js';

const GEN_FIXTURES = fileURLToPath(new URL('../fixtures/generator/', import.meta.url));
const DEMO_ZIP = join(GEN_FIXTURES, 'Demo.zip');
const previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
let urlServer: HttpsServerHandle | undefined;
let urlBase = '';

beforeAll(async () => {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  urlServer = await startHttpsServer({ root: GEN_FIXTURES, port: 0 });
  urlBase = urlServer.baseUrl;
});

afterAll(async () => {
  if (urlServer !== undefined) await urlServer.close();
  if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
});

function validate(manifest: Parameters<typeof checkManifest>[0], home = '/Users/test'): void {
  const issues = checkManifest(manifest, {
    expectedId: (manifest as { id: string }).id,
    home,
    hostArch: 'x86_64',
    osVersion: '14.0',
    phase: 'load',
  });
  expect(issues).toEqual([]);
}

describe('mup-gen url mode', () => {
  it('downloads a direct link, inspects the bundle and writes a schema-valid manifest', async () => {
    const link = urlBase + '/Demo.zip';
    const out = capture();
    const code = await runGenerator(['url', link, '--now', FIXED_NOW], { io: out.io, deps: deps() });
    expect(code).toBe(0);
    const manifest = JSON.parse(out.stdout());
    const expectedSha = await sha256File(DEMO_ZIP);
    expect(manifest.id).toBe('demo');
    expect(manifest.name).toBe('Demo App');
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.vendor).toBe('com');
    expect(manifest.upstream).toMatchObject({ source: 'direct-url', ref: link.replace('https://', ''), url: link, syncedAt: FIXED_NOW });
    expect(manifest.artifacts[0]).toMatchObject({
      type: 'app', format: 'zip', url: link, sha256: expectedSha, arch: ['universal'],
      bundleId: 'com.example.demo', bundleName: 'Demo.app',
      install: { scope: 'user', dir: '~/Applications' },
    });
    expect(manifest.artifacts[0].size).toBeGreaterThan(0);
    expect(manifest.update.strategy).toBe('managed');
    expect(manifest.uninstall.bundleIds).toEqual(['com.example.demo']);
    expect(manifest.provenance).toMatchObject({
      converter: { name: 'mup-gen', version: '9.9.9', protocol: 1 },
      convertedAt: FIXED_NOW,
      sourceRepo: 'direct-url',
    });
    expect(out.stderr()).toBe('');
    validate(manifest);
  });

  it('honours --id and writes <out>/manifests/<id>.json', async () => {
    const box = sandbox();
    try {
      const out = capture();
      const code = await runGenerator(
        ['url', urlBase + '/Demo.zip', '--id', 'my-demo', '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(0);
      const file = join(box.dir, 'manifests', 'my-demo.json');
      expect(existsSync(file)).toBe(true);
      expect(out.stdout()).toBe('Wrote ' + file + '\n');
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      expect(manifest.id).toBe('my-demo');
      validate(manifest);
    } finally {
      box.cleanup();
    }
  });

  it('previews --submit --dry-run without writing any file', async () => {
    const box = sandbox();
    try {
      mkdirSync(join(box.dir, 'source'), { recursive: true });
      writeFileSync(join(box.dir, 'source', 'index.json'), JSON.stringify({ schemaVersion: 1, packages: [] }));
      const out = capture();
      const code = await runGenerator(
        ['url', urlBase + '/Demo.zip', '--submit', box.dir, '--dry-run', '--now', FIXED_NOW],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(0);
      expect(out.stdout()).toContain('Dry run: no files written');
      expect(out.stdout()).toContain('Would write ' + join(box.dir, 'manual', 'manifests', 'demo.json'));
      expect(existsSync(join(box.dir, 'manual'))).toBe(false);
    } finally {
      box.cleanup();
    }
  });

  it('returns USAGE for a missing or non-https link and UNSUPPORTED for http and pkg', async () => {
    const missing = capture();
    expect(await runGenerator(['url'], { io: missing.io, deps: deps() })).toBe(2);
    const ftp = capture();
    expect(await runGenerator(['url', 'ftp://example.com/Demo.zip'], { io: ftp.io, deps: deps() })).toBe(2);
    const http = capture();
    expect(await runGenerator(['url', 'http://example.com/Demo.zip'], { io: http.io, deps: deps() })).toBe(7);
    const pkg = capture();
    expect(await runGenerator(['url', 'https://example.com/Demo.pkg'], { io: pkg.io, deps: deps() })).toBe(7);
  });

  it('rejects an extensionless link without --format', async () => {
    const out = capture();
    expect(await runGenerator(['url', 'https://example.com/download?id=42'], { io: out.io, deps: deps() })).toBe(2);
    expect(out.stderr()).toContain('cannot infer the artifact format');
  });

  it('returns VERIFY when the supplied --sha256 does not match', async () => {
    const out = capture();
    const code = await runGenerator(
      ['url', urlBase + '/Demo.zip', '--sha256', 'a'.repeat(64)],
      { io: out.io, deps: deps() },
    );
    expect(code).toBe(4);
    expect(out.stderr()).toContain('SHA-256 mismatch');
  });

  it('returns VERIFY when the link cannot be downloaded', async () => {
    const out = capture();
    const code = await runGenerator(['url', urlBase + '/missing.zip'], { io: out.io, deps: deps() });
    expect(code).toBe(4);
  });

  it('rejects --url, --tag, --asset and --archive in url mode', async () => {
    for (const extra of [
      ['--url', 'https://example.com/Demo.zip'],
      ['--tag', 'v1.2.3'],
      ['--asset', 'Demo'],
      ['--archive', '/tmp/Demo.zip'],
    ]) {
      const out = capture();
      expect(await runGenerator(['url', urlBase + '/Demo.zip', ...extra], { io: out.io, deps: deps() })).toBe(2);
    }
  });
});
