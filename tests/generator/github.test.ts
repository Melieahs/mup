import { describe, expect, it } from 'vitest';
import { copyFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkManifest } from '../../src/core/manifest.js';
import { sha256File } from '../../src/platform/fsx.js';
import { runCmd } from '../../src/platform/exec.js';
import { parseGithubInput } from '../../src/generator/github.js';
import { runGenerator } from '../../src/generator/cli.js';
import { DEMO_APP, DEMO_ZIP, FIXED_NOW, capture, deps, jsonResponse, release, sandbox } from './helpers.js';

function codeOf(fn: () => unknown): number {
  try {
    fn();
  } catch (err) {
    return (err as { code?: number }).code ?? 0;
  }
  throw new Error('expected an error');
}

function fetchReleaseFor(body: unknown, calls?: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    calls?.push(String(input));
    return jsonResponse(body);
  }) as typeof fetch;
}

describe('parseGithubInput', () => {
  it('accepts owner/repo and repository URLs', () => {
    expect(parseGithubInput('owner/repo')).toEqual({ owner: 'owner', repo: 'repo' });
    expect(parseGithubInput('https://github.com/owner/repo.git')).toEqual({ owner: 'owner', repo: 'repo' });
    expect(parseGithubInput('https://github.com/owner/repo/')).toEqual({ owner: 'owner', repo: 'repo' });
  });

  it('accepts release pages and direct asset links', () => {
    expect(parseGithubInput('https://github.com/owner/repo/releases/tag/v1.2.3')).toEqual({
      owner: 'owner', repo: 'repo', tag: 'v1.2.3',
    });
    expect(parseGithubInput('https://github.com/owner/repo/releases/download/v1.2.3/Demo.dmg')).toEqual({
      owner: 'owner', repo: 'repo', tag: 'v1.2.3', asset: 'Demo.dmg',
    });
    expect(parseGithubInput('https://github.com/owner/repo/releases/latest/download/Demo.dmg')).toEqual({
      owner: 'owner', repo: 'repo', asset: 'Demo.dmg',
    });
  });

  it('decodes tags that contain slashes', () => {
    const parsed = parseGithubInput('https://github.com/owner/repo/releases/tag/release%2F1.2.3');
    expect(parsed.tag).toBe('release/1.2.3');
  });

  it('rejects non-github and plain http inputs with USAGE', () => {
    expect(codeOf(() => parseGithubInput('http://github.com/owner/repo'))).toBe(2);
    expect(codeOf(() => parseGithubInput('https://gitlab.com/owner/repo'))).toBe(2);
    expect(codeOf(() => parseGithubInput('git@github.com:owner/repo.git'))).toBe(2);
    expect(codeOf(() => parseGithubInput('owner/repo/extra'))).toBe(2);
  });
});

describe('mup-gen github mode (mocked API)', () => {
  it('uses the latest release endpoint and prefers asset.digest without downloading', async () => {
    const box = sandbox();
    try {
      const calls: string[] = [];
      const digest = 'b'.repeat(64);
      const body = release([{
        name: 'Demo.app.zip',
        size: 123,
        browser_download_url: 'https://example.com/Demo.app.zip',
        digest: 'sha256:' + digest,
      }]);
      const out = capture();
      const code = await runGenerator(
        ['owner/repo', '--no-inspect', '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body, calls) }) },
      );
      expect(code).toBe(0);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain('/releases/latest');
      const manifest = JSON.parse(readFileSync(join(box.dir, 'manifests', 'owner-repo.json'), 'utf8'));
      expect(manifest.id).toBe('owner-repo');
      expect(manifest.version).toBe('1.2.3');
      expect(manifest.artifacts[0].sha256).toBe(digest);
      expect(manifest.artifacts[0].bundleName).toBe('Demo.app');
      expect(manifest.artifacts[0].arch).toEqual(['x86_64']);
      expect(manifest.update.strategy).toBe('managed');
      expect(manifest.notes).toBe('Generated without inspecting the bundle; bundleId and os.min unknown');
      const issues = checkManifest(manifest, {
        manifestPath: join(box.dir, 'manifests', 'owner-repo.json'),
        sourceRoot: box.dir,
        expectedId: 'owner-repo',
        home: '/Users/test',
        hostArch: 'x86_64',
        osVersion: '14.0',
        phase: 'load',
      });
      expect(issues).toEqual([]);
    } finally {
      box.cleanup();
    }
  });

  it('uses --tag and the tags endpoint, leaving sha256 absent when the digest is missing', async () => {
    const box = sandbox();
    try {
      const calls: string[] = [];
      const body = release([{
        name: 'Demo.app.dmg', size: 10, browser_download_url: 'https://example.com/Demo.dmg', digest: null,
      }], 'v2.0.0');
      const out = capture();
      const code = await runGenerator(
        ['github', 'owner/repo', '--no-inspect', '--bundle-name', 'Demo.app', '--tag', 'v2.0.0', '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body, calls) }) },
      );
      expect(code).toBe(0);
      expect(calls[0]).toContain('/releases/tags/v2.0.0');
      const manifest = JSON.parse(readFileSync(join(box.dir, 'manifests', 'owner-repo.json'), 'utf8'));
      expect(manifest.version).toBe('2.0.0');
      expect(manifest.artifacts[0].sha256).toBeUndefined();
      expect(manifest.update.strategy).toBe('manual');
      expect(manifest.artifacts[0].format).toBe('dmg');
    } finally {
      box.cleanup();
    }
  });

  it('downloads a file asset, unpacks it and reads Info.plist fields', async () => {
    const box = sandbox();
    try {
      const archive = join(box.dir, 'Demo-1.2.3.zip');
      copyFileSync(DEMO_ZIP, archive);
      const size = statSync(archive).size;
      const body = release([{
        name: 'Demo-1.2.3.zip',
        size,
        browser_download_url: pathToFileURL(archive).href,
        digest: null,
      }]);
      const out = capture();
      const code = await runGenerator(
        ['owner/repo', '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
      );
      expect(code).toBe(0);
      const manifest = JSON.parse(readFileSync(join(box.dir, 'manifests', 'owner-repo.json'), 'utf8'));
      expect(manifest.name).toBe('Demo App');
      expect(manifest.version).toBe('1.2.3');
      expect(manifest.os).toEqual({ min: '13', arch: ['universal'] });
      expect(manifest.artifacts[0]).toMatchObject({
        format: 'zip',
        arch: ['universal'],
        bundleId: 'com.example.demo',
        bundleName: 'Demo.app',
        size,
      });
      expect(manifest.artifacts[0].sha256).toBe(await sha256File(archive));
      expect(manifest.update.strategy).toBe('managed');
      const issues = checkManifest(manifest, {
        manifestPath: join(box.dir, 'manifests', 'owner-repo.json'),
        sourceRoot: box.dir,
        expectedId: 'owner-repo',
        home: '/Users/test',
        hostArch: 'x86_64',
        osVersion: '14.0',
        phase: 'load',
      });
      expect(issues).toEqual([]);
    } finally {
      box.cleanup();
    }
  });

  it('keeps the real .app name for dmg assets', async () => {
    const box = sandbox();
    try {
      const dmg = join(box.dir, 'Demo-1.2.3.dmg');
      const created = runCmd('hdiutil', [
        'create', '-volname', 'Demo', '-srcfolder', DEMO_APP, '-ov', '-format', 'UDZO', dmg,
      ], { timeoutMs: 120_000 });
      expect(created.ok).toBe(true);
      const body = release([{
        name: 'Demo-1.2.3.dmg',
        size: statSync(dmg).size,
        browser_download_url: pathToFileURL(dmg).href,
        digest: null,
      }]);
      const out = capture();
      const code = await runGenerator(
        ['owner/repo', '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
      );
      expect(code).toBe(0);
      const manifest = JSON.parse(readFileSync(join(box.dir, 'manifests', 'owner-repo.json'), 'utf8'));
      expect(manifest.name).toBe('Demo App');
      expect(manifest.artifacts[0].format).toBe('dmg');
      expect(manifest.artifacts[0].bundleName).toBe('Demo.app');
      expect(manifest.artifacts[0].install.target ?? manifest.artifacts[0].bundleName).toBe('Demo.app');
      expect(manifest.artifacts[0].bundleName).not.toBe('inspected.app');
    } finally {
      box.cleanup();
    }
  }, 60_000);

  it('infers the format of an extensionless direct asset from content_type', async () => {
    const box = sandbox();
    try {
      const archive = join(box.dir, 'mup-0.5.0-darwin-x64');
      copyFileSync(DEMO_ZIP, archive);
      const assetName = 'mup-0.5.0-darwin-x64';
      const body = release([{
        name: assetName,
        size: statSync(archive).size,
        browser_download_url: pathToFileURL(archive).href,
        digest: null,
        content_type: 'application/zip',
      }]);
      const out = capture();
      const code = await runGenerator(
        ['https://github.com/owner/repo/releases/download/v1.2.3/' + assetName, '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
      );
      expect(code).toBe(0);
      const manifest = JSON.parse(readFileSync(join(box.dir, 'manifests', 'owner-repo.json'), 'utf8'));
      expect(manifest.artifacts[0].format).toBe('zip');
      expect(manifest.artifacts[0].bundleName).toBe('Demo.app');
    } finally {
      box.cleanup();
    }
  });

  it('accepts --format for an extensionless direct asset without content_type', async () => {
    const box = sandbox();
    try {
      const archive = join(box.dir, 'mup-0.5.0-darwin-x64');
      copyFileSync(DEMO_ZIP, archive);
      const assetName = 'mup-0.5.0-darwin-x64';
      const body = release([{
        name: assetName,
        size: statSync(archive).size,
        browser_download_url: pathToFileURL(archive).href,
        digest: null,
        content_type: null,
      }]);
      const out = capture();
      const code = await runGenerator(
        ['https://github.com/owner/repo/releases/download/v1.2.3/' + assetName, '--format', 'zip', '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
      );
      expect(code).toBe(0);
      const manifest = JSON.parse(readFileSync(join(box.dir, 'manifests', 'owner-repo.json'), 'utf8'));
      expect(manifest.artifacts[0].format).toBe('zip');
    } finally {
      box.cleanup();
    }
  });

  it('returns USAGE with a --format hint for an unknown extensionless direct asset', async () => {
    const box = sandbox();
    try {
      const assetName = 'mup-0.5.0-darwin-x64';
      const body = release([{
        name: assetName,
        size: 1,
        browser_download_url: 'https://example.com/' + assetName,
        digest: null,
        content_type: 'application/octet-stream',
      }]);
      const out = capture();
      const code = await runGenerator(
        ['https://github.com/owner/repo/releases/download/v1.2.3/' + assetName, '--out', box.dir],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
      );
      expect(code).toBe(2);
      expect(out.stderr()).toContain('cannot infer the artifact format');
      expect(out.stderr()).toContain('--format');
    } finally {
      box.cleanup();
    }
  });

  it('returns VERIFY when the asset exceeds --max-download-mb', async () => {
    const box = sandbox();
    try {
      const archive = join(box.dir, 'Demo-1.2.3.zip');
      copyFileSync(DEMO_ZIP, archive);
      const body = release([{
        name: 'Demo-1.2.3.zip',
        size: 2 * 1024 * 1024,
        browser_download_url: pathToFileURL(archive).href,
        digest: null,
      }]);
      const out = capture();
      const code = await runGenerator(
        ['owner/repo', '--max-download-mb', '1', '--out', box.dir],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
      );
      expect(code).toBe(4);
      expect(out.stderr()).toContain('larger than --max-download-mb');
    } finally {
      box.cleanup();
    }
  });

  it('verifies a declared digest and fails with VERIFY when it does not match', async () => {
    const box = sandbox();
    try {
      const archive = join(box.dir, 'Demo-1.2.3.zip');
      copyFileSync(DEMO_ZIP, archive);
      const body = release([{
        name: 'Demo-1.2.3.zip',
        size: statSync(archive).size,
        browser_download_url: pathToFileURL(archive).href,
        digest: 'sha256:' + 'c'.repeat(64),
      }]);
      const out = capture();
      const code = await runGenerator(
        ['owner/repo', '--now', FIXED_NOW],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
      );
      expect(code).toBe(4);
      expect(out.stderr()).toContain('SHA-256 mismatch');
    } finally {
      box.cleanup();
    }
  });

  it('returns NOT_FOUND for 404 and VERIFY for persistent 5xx', async () => {
    const notFound = capture();
    const notFoundFetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
    expect(await runGenerator(
      ['owner/repo', '--no-inspect'],
      { io: notFound.io, deps: deps({ fetchImpl: notFoundFetch }) },
    )).toBe(3);
    expect(notFound.stderr()).toContain('release not found');

    const serverError = capture();
    const failing = (async () => new Response('{}', { status: 500 })) as typeof fetch;
    expect(await runGenerator(
      ['owner/repo', '--no-inspect'],
      { io: serverError.io, deps: deps({ fetchImpl: failing }) },
    )).toBe(4);
  });

  it('requires --bundle-name when --no-inspect cannot infer it', async () => {
    const body = release([{
      name: 'Demo.zip', size: 1, browser_download_url: 'https://example.com/Demo.zip', digest: null,
    }]);
    const out = capture();
    const code = await runGenerator(
      ['owner/repo', '--no-inspect'],
      { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
    );
    expect(code).toBe(1);
    expect(out.stderr()).toContain('cannot infer bundleName');
    expect(out.stderr()).toContain('--bundle-name');
  });

  it('falls back to normal asset selection when --tag overrides a direct asset link', async () => {
    const box = sandbox();
    try {
      const body = release([{
        name: 'Other.app.zip', size: 1, browser_download_url: 'https://example.com/Other.app.zip', digest: 'sha256:' + 'd'.repeat(64),
      }], 'v2.0.0');
      const out = capture();
      const code = await runGenerator(
        ['https://github.com/owner/repo/releases/download/v1/Old.app.zip', '--tag', 'v2.0.0', '--no-inspect', '--out', box.dir, '--now', FIXED_NOW],
        { io: out.io, deps: deps({ fetchImpl: fetchReleaseFor(body) }) },
      );
      expect(code).toBe(0);
      const manifest = JSON.parse(readFileSync(join(box.dir, 'manifests', 'owner-repo.json'), 'utf8'));
      expect(manifest.artifacts[0].url).toBe('https://example.com/Other.app.zip');
      expect(manifest.artifacts[0].bundleName).toBe('Other.app');
    } finally {
      box.cleanup();
    }
  });
});
