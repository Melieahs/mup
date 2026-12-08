import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkManifest } from '../../src/core/manifest.js';
import { sha256File } from '../../src/platform/fsx.js';
import { runGenerator } from '../../src/generator/cli.js';
import { DEMO_APP, FIXED_NOW, capture, deps, sandbox } from './helpers.js';

const URL_ZIP = 'https://example.com/Demo-1.2.3.zip';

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

describe('mup-gen app mode', () => {
  it('generates a schema-valid manifest and prints only JSON on stdout', async () => {
    const out = capture();
    const code = await runGenerator(
      ['app', DEMO_APP, '--url', URL_ZIP, '--now', FIXED_NOW],
      { io: out.io, deps: deps() },
    );
    expect(code).toBe(0);
    const manifest = JSON.parse(out.stdout());
    expect(manifest.id).toBe('demo');
    expect(manifest.name).toBe('Demo App');
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.vendor).toBe('com');
    expect(manifest.upstream).toMatchObject({ source: 'local-app', ref: 'Demo.app', syncedAt: FIXED_NOW });
    expect(manifest.os).toEqual({ min: '13', arch: ['universal'] });
    expect(manifest.artifacts[0]).toMatchObject({
      type: 'app', format: 'zip', url: URL_ZIP, arch: ['universal'],
      bundleId: 'com.example.demo', bundleName: 'Demo.app',
      install: { scope: 'user', dir: '~/Applications' },
    });
    expect(manifest.update.strategy).toBe('manual');
    expect(manifest.uninstall.bundleIds).toEqual(['com.example.demo']);
    expect(manifest.provenance).toMatchObject({
      converter: { name: 'mup-gen', version: '9.9.9', protocol: 1 },
      convertedAt: FIXED_NOW,
      sourceRepo: 'local-app',
    });
    expect(out.stderr()).toBe('warning: no sha256 provided; update.strategy=manual\n');
    validate(manifest);
  });

  it('infers format from the URL and honours --format as an override', async () => {
    const out = capture();
    const dmgUrl = 'https://example.com/Demo-1.2.3.dmg?sign=abc&t=1';
    expect(await runGenerator(['app', DEMO_APP, '--url', dmgUrl, '--now', FIXED_NOW], { io: out.io, deps: deps() })).toBe(0);
    expect(JSON.parse(out.stdout()).artifacts[0]).toMatchObject({ format: 'dmg', url: dmgUrl });

    const forced = capture();
    expect(await runGenerator(['app', DEMO_APP, '--url', dmgUrl, '--format', 'zip', '--now', FIXED_NOW], { io: forced.io, deps: deps() })).toBe(0);
    const manifest = JSON.parse(forced.stdout());
    expect(manifest.artifacts[0].format).toBe('zip');
    validate(manifest);
  });

  it('writes <out>/manifests/<id>.json', async () => {
    const box = sandbox();
    try {
      const out = capture();
      const code = await runGenerator(
        ['app', DEMO_APP, '--url', URL_ZIP, '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(0);
      const file = join(box.dir, 'manifests', 'demo.json');
      expect(existsSync(file)).toBe(true);
      expect(out.stdout()).toBe('Wrote ' + file + '\n');
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      expect(manifest.id).toBe('demo');
      validate(manifest);
    } finally {
      box.cleanup();
    }
  });

  it('packs --archive as zip and backfills size and sha256', async () => {
    const box = sandbox();
    try {
      const archive = join(box.dir, 'Demo.zip');
      const out = capture();
      const code = await runGenerator(
        ['app', DEMO_APP, '--url', URL_ZIP, '--archive', archive, '--now', FIXED_NOW],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(0);
      expect(existsSync(archive)).toBe(true);
      const sha = await sha256File(archive);
      const manifest = JSON.parse(out.stdout());
      expect(manifest.artifacts[0].sha256).toBe(sha);
      expect(manifest.artifacts[0].size).toBeGreaterThan(0);
      expect(manifest.artifacts[0].format).toBe('zip');
      expect(manifest.update.strategy).toBe('managed');
      validate(manifest);
    } finally {
      box.cleanup();
    }
  });

  it('refuses to overwrite an existing archive without --force', async () => {
    const box = sandbox();
    try {
      const archive = join(box.dir, 'Demo.zip');
      writeFileSync(archive, 'old');
      const out = capture();
      const code = await runGenerator(
        ['app', DEMO_APP, '--url', URL_ZIP, '--archive', archive, '--now', FIXED_NOW],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(1);
      expect(out.stderr()).toContain('refusing to overwrite');
      expect(readFileSync(archive, 'utf8')).toBe('old');
    } finally {
      box.cleanup();
    }
  });

  it('rejects a --sha256 that does not match the created archive', async () => {
    const box = sandbox();
    try {
      const out = capture();
      const code = await runGenerator(
        ['app', DEMO_APP, '--url', URL_ZIP, '--archive', join(box.dir, 'Demo.zip'), '--sha256', 'a'.repeat(64), '--now', FIXED_NOW],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(1);
      expect(out.stderr()).toContain('does not match');
    } finally {
      box.cleanup();
    }
  });

  it('returns USAGE without --url, UNSUPPORTED for http, NOT_FOUND for non-app paths', async () => {
    const box = sandbox();
    try {
      const missingUrl = capture();
      expect(await runGenerator(['app', DEMO_APP], { io: missingUrl.io, deps: deps() })).toBe(2);
      const http = capture();
      expect(await runGenerator(['app', DEMO_APP, '--url', 'http://example.com/Demo.zip'], { io: http.io, deps: deps() })).toBe(7);
      const plain = join(box.dir, 'plain');
      mkdirSync(plain, { recursive: true });
      const notApp = capture();
      expect(await runGenerator(['app', plain, '--url', URL_ZIP], { io: notApp.io, deps: deps() })).toBe(3);
    } finally {
      box.cleanup();
    }
  });

  it('rejects --out that names an existing file with USAGE', async () => {
    const box = sandbox();
    try {
      const file = join(box.dir, 'out.txt');
      writeFileSync(file, 'not a directory');
      const out = capture();
      const code = await runGenerator(
        ['app', DEMO_APP, '--url', URL_ZIP, '--out', file],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(2);
      expect(out.stderr()).toContain('not a directory');
    } finally {
      box.cleanup();
    }
  });

  it('returns RUNTIME for a missing app bundle', async () => {
    const out = capture();
    const code = await runGenerator(
      ['app', '/nonexistent/Demo.app', '--url', URL_ZIP],
      { io: out.io, deps: deps() },
    );
    expect(code).toBe(1);
    expect(out.stderr()).toContain('app bundle not found');
  });

  it('emits the {ok,command,data} envelope for --json and no stderr', async () => {
    const out = capture();
    const code = await runGenerator(
      ['app', DEMO_APP, '--url', URL_ZIP, '--json', '--now', FIXED_NOW],
      { io: out.io, deps: deps() },
    );
    expect(code).toBe(0);
    expect(out.stderr()).toBe('');
    const envelope = JSON.parse(out.stdout());
    expect(envelope.ok).toBe(true);
    expect(envelope.command).toBe('gen');
    expect(envelope.data.path).toBeNull();
    expect(envelope.data.manifest.id).toBe('demo');
    expect(envelope.data.warnings).toContain('warning: no sha256 provided; update.strategy=manual');
  });

  it('submits to manual/ once and reports an identical manifest as already present', async () => {
    const box = sandbox();
    try {
      const repo = join(box.dir, 'repo');
      mkdirSync(join(repo, 'source'), { recursive: true });
      writeFileSync(join(repo, 'source', 'index.json'), JSON.stringify({ schemaVersion: 1, packages: [] }));
      const args = [
        'app', DEMO_APP, '--url', URL_ZIP, '--sha256', 'a'.repeat(64), '--submit', repo, '--now', FIXED_NOW,
      ];
      const first = capture();
      expect(await runGenerator(args, { io: first.io, deps: deps() })).toBe(0);
      const manifestFile = join(repo, 'manual', 'manifests', 'demo.json');
      expect(existsSync(manifestFile)).toBe(true);
      expect(first.stdout()).toContain('Wrote ' + manifestFile);
      expect(first.stdout()).toContain('Next steps:');
      expect(first.stdout()).toContain('git push origin HEAD:manual/demo');
      const index = JSON.parse(readFileSync(join(repo, 'manual', 'index.json'), 'utf8'));
      expect(index.packages).toEqual([{ id: 'demo', name: 'Demo App', version: '1.2.3', manifest: 'manifests/demo.json' }]);
      const second = capture();
      expect(await runGenerator(args, { io: second.io, deps: deps() })).toBe(0);
      expect(second.stdout()).toBe('Already present: ' + manifestFile + '\n');
    } finally {
      box.cleanup();
    }
  });

  it('previews --submit --dry-run without writing any file', async () => {
    const box = sandbox();
    try {
      const repo = join(box.dir, 'repo');
      mkdirSync(join(repo, 'source'), { recursive: true });
      writeFileSync(join(repo, 'source', 'index.json'), JSON.stringify({ schemaVersion: 1, packages: [] }));
      const out = capture();
      const code = await runGenerator(
        ['app', DEMO_APP, '--url', URL_ZIP, '--sha256', 'a'.repeat(64), '--submit', repo, '--dry-run', '--now', FIXED_NOW],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(0);
      const manifestFile = join(repo, 'manual', 'manifests', 'demo.json');
      expect(out.stdout()).toContain('Dry run: no files written');
      expect(out.stdout()).toContain('Would write ' + manifestFile);
      expect(out.stdout()).toContain('Would update ' + join(repo, 'manual', 'index.json') + ' (demo 1.2.3)');
      expect(out.stdout()).not.toContain('Wrote ');
      expect(existsSync(join(repo, 'manual'))).toBe(false);
    } finally {
      box.cleanup();
    }
  });

  it('rejects a submit id already provided by the automatic source', async () => {
    const box = sandbox();
    try {
      const repo = join(box.dir, 'repo');
      mkdirSync(join(repo, 'source'), { recursive: true });
      writeFileSync(join(repo, 'source', 'index.json'), JSON.stringify({
        schemaVersion: 1,
        packages: [{ id: 'demo', name: 'Demo', version: '1.0.0', manifest: 'manifests/demo.json' }],
      }));
      const out = capture();
      const code = await runGenerator(
        ['app', DEMO_APP, '--url', URL_ZIP, '--sha256', 'a'.repeat(64), '--submit', repo, '--now', FIXED_NOW],
        { io: out.io, deps: deps() },
      );
      expect(code).toBe(1);
      expect(out.stderr()).toContain('automatic source');
    } finally {
      box.cleanup();
    }
  });
});
