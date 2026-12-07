import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareManifestText } from '../../src/generator/emit.js';
import { runGenerator } from '../../src/generator/cli.js';
import { DEMO_APP, FIXED_NOW, capture, deps, sandbox } from './helpers.js';

const URL_ZIP = 'https://example.com/Demo-1.2.3.zip';
const SHA = 'a'.repeat(64);
const NOW_1 = '2026-01-02T03:04:05Z';
const NOW_2 = '2026-02-03T04:05:06Z';

function prepareRepo(dir: string): string {
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'source'), { recursive: true });
  writeFileSync(join(repo, 'source', 'index.json'), JSON.stringify({ schemaVersion: 1, packages: [] }));
  return repo;
}

function manifestFile(repo: string): string {
  return join(repo, 'manual', 'manifests', 'demo.json');
}

function args(repo: string, now: string, extra: string[] = []): string[] {
  return [
    'app', DEMO_APP, '--url', URL_ZIP, '--sha256', SHA,
    '--submit', repo, '--now', now, ...extra,
  ];
}

async function runApp(repo: string, now: string, extra: string[] = []) {
  const out = capture();
  const code = await runGenerator(args(repo, now, extra), { io: out.io, deps: deps() });
  return { code, out };
}

function readManifest(repo: string): Record<string, unknown> {
  return JSON.parse(readFileSync(manifestFile(repo), 'utf8')) as Record<string, unknown>;
}

describe('submit manifest comparison (section 10.3.1)', () => {
  it('ignores the two volatile timestamps and object key order', () => {
    const left = JSON.stringify({
      schemaVersion: 1,
      id: 'demo',
      name: 'Demo',
      upstream: { source: 'local-app', ref: 'Demo.app', syncedAt: NOW_1 },
      artifacts: [{ url: URL_ZIP, sha256: SHA }],
      provenance: { converter: { name: 'mup-gen' }, convertedAt: NOW_1, sourceRepo: 'local-app' },
    });
    const right = JSON.stringify({
      provenance: { sourceRepo: 'local-app', convertedAt: NOW_2, converter: { name: 'mup-gen' } },
      artifacts: [{ sha256: SHA, url: URL_ZIP }],
      upstream: { syncedAt: NOW_2, ref: 'Demo.app', source: 'local-app' },
      name: 'Demo',
      id: 'demo',
      schemaVersion: 1,
    });
    expect(compareManifestText(left, right)).toEqual({
      equivalent: true,
      differences: [],
      differenceCount: 0,
    });
  });

  it('treats null and a missing key as different, and array order as significant', () => {
    const comparison = compareManifestText(
      JSON.stringify({ value: null, list: [1, 2] }),
      JSON.stringify({ list: [2, 1] }),
    );
    expect(comparison.equivalent).toBe(false);
    expect(comparison.differences).toContain('/value');
    expect(comparison.differences).toContain('/list/0');
    expect(comparison.differences).toContain('/list/1');
  });

  it('compares numbers by value and escapes JSON Pointer segments', () => {
    expect(compareManifestText('{"n":1}', '{"n":1.0}').equivalent).toBe(true);
    const comparison = compareManifestText('{"a/b":1,"x~y":1}', '{"a/b":2,"x~y":2}');
    expect(comparison.differences).toEqual(['/a~1b', '/x~0y']);
  });

  it('lists at most ten differences and counts the rest', () => {
    const left: Record<string, number> = {};
    const right: Record<string, number> = {};
    for (let index = 0; index < 13; index += 1) {
      left['k' + index] = 1;
      right['k' + index] = 2;
    }
    const comparison = compareManifestText(JSON.stringify(left), JSON.stringify(right));
    expect(comparison.equivalent).toBe(false);
    expect(comparison.differences).toHaveLength(10);
    expect(comparison.differenceCount).toBe(13);
  });

  it('marks an unparseable existing manifest as different without repairing it', () => {
    const comparison = compareManifestText('{not json', '{}');
    expect(comparison.equivalent).toBe(false);
    expect(comparison.error).toContain('not valid JSON');
  });
});

describe('mup-gen --submit idempotency', () => {
  it('reports already present for a second submit with a different --now', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      const first = await runApp(repo, NOW_1);
      expect(first.code).toBe(0);
      expect(first.out.stdout()).toContain('Wrote ');
      const before = readFileSync(manifestFile(repo), 'utf8');

      const second = await runApp(repo, NOW_2);
      expect(second.code).toBe(0);
      expect(second.out.stdout()).toBe('Already present: ' + manifestFile(repo) + '\n');
      expect(readFileSync(manifestFile(repo), 'utf8')).toBe(before);
    } finally {
      box.cleanup();
    }
  });

  it('reports JSON Pointer differences and exits 1 when a field changed', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      expect((await runApp(repo, NOW_1)).code).toBe(0);
      const manifest = readManifest(repo);
      manifest.name = 'Renamed App';
      writeFileSync(manifestFile(repo), JSON.stringify(manifest, null, 2) + '\n');

      const conflict = await runApp(repo, NOW_2);
      expect(conflict.code).toBe(1);
      expect(conflict.out.stderr()).toContain('different content');
      expect(conflict.out.stderr()).toContain('/name');
      expect(conflict.out.stderr()).toContain('re-run with --force to overwrite');
      expect(readManifest(repo).name).toBe('Renamed App');
    } finally {
      box.cleanup();
    }
  });

  it('caps the conflict report at ten pointers and summarizes the rest', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      expect((await runApp(repo, NOW_1)).code).toBe(0);
      const manifest = readManifest(repo) as any;
      manifest.name = 'Other';
      manifest.version = '9.9.9';
      manifest.description = 'changed';
      manifest.homepage = 'https://example.org/changed';
      manifest.vendor = 'other';
      manifest.notes = 'changed';
      manifest.upstream.ref = 'Other.app';
      manifest.provenance.sourceRepo = 'other';
      manifest.artifacts[0].url = 'https://example.com/Other.zip';
      manifest.artifacts[0].sha256 = 'b'.repeat(64);
      manifest.artifacts[0].bundleName = 'Other.app';
      manifest.artifacts[0].install.dir = '~/Other';
      manifest.os.min = '14';
      manifest.update.strategy = 'self';
      manifest.uninstall.bundleIds = ['com.example.other'];
      writeFileSync(manifestFile(repo), JSON.stringify(manifest, null, 2) + '\n');

      const conflict = await runApp(repo, NOW_2);
      expect(conflict.code).toBe(1);
      expect(conflict.out.stderr()).toContain('/name');
      expect(conflict.out.stderr()).toMatch(/\.\.\. and \d+ more/);
    } finally {
      box.cleanup();
    }
  });

  it('overwrites an equivalent manifest with --force and writes the new timestamps', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      expect((await runApp(repo, NOW_1)).code).toBe(0);
      const before = readFileSync(manifestFile(repo), 'utf8');

      const forced = await runApp(repo, NOW_2, ['--force']);
      expect(forced.code).toBe(0);
      expect(forced.out.stdout()).toContain('Overwrote: ' + manifestFile(repo));
      expect(forced.out.stdout()).toContain('Updated: ' + join(repo, 'manual', 'index.json'));
      expect(forced.out.stdout()).toContain('manual: update demo 1.2.3');
      const after = readFileSync(manifestFile(repo), 'utf8');
      expect(after).not.toBe(before);
      expect(readManifest(repo).provenance).toMatchObject({ convertedAt: NOW_2 });
    } finally {
      box.cleanup();
    }
  });

  it('treats a corrupt existing manifest as different, then --force replaces it', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      expect((await runApp(repo, NOW_1)).code).toBe(0);
      writeFileSync(manifestFile(repo), '{not json');

      const conflict = await runApp(repo, NOW_2);
      expect(conflict.code).toBe(1);
      expect(conflict.out.stderr()).toContain('not valid JSON');
      expect(readFileSync(manifestFile(repo), 'utf8')).toBe('{not json');

      const forced = await runApp(repo, NOW_2, ['--force']);
      expect(forced.code).toBe(0);
      expect(readManifest(repo).id).toBe('demo');
    } finally {
      box.cleanup();
    }
  });
});

describe('mup-gen --submit --dry-run states', () => {
  it('reports would write and writes nothing', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      const result = await runApp(repo, NOW_1, ['--dry-run']);
      expect(result.code).toBe(0);
      expect(result.out.stdout()).toContain('Would write ' + manifestFile(repo));
      expect(result.out.stdout()).toContain('Would update ' + join(repo, 'manual', 'index.json') + ' (demo 1.2.3)');
      expect(existsSync(join(repo, 'manual'))).toBe(false);
    } finally {
      box.cleanup();
    }
  });

  it('reports already present with a different --now and writes nothing', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      expect((await runApp(repo, NOW_1)).code).toBe(0);
      const before = readFileSync(manifestFile(repo), 'utf8');
      const result = await runApp(repo, NOW_2, ['--dry-run']);
      expect(result.code).toBe(0);
      expect(result.out.stdout()).toContain('Already present: ' + manifestFile(repo) + ' (dry run; no files written)');
      expect(readFileSync(manifestFile(repo), 'utf8')).toBe(before);
    } finally {
      box.cleanup();
    }
  });

  it('reports would overwrite with --force and writes nothing', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      expect((await runApp(repo, NOW_1)).code).toBe(0);
      const before = readFileSync(manifestFile(repo), 'utf8');
      const result = await runApp(repo, NOW_2, ['--dry-run', '--force']);
      expect(result.code).toBe(0);
      expect(result.out.stdout()).toContain('Would overwrite ' + manifestFile(repo));
      expect(result.out.stdout()).toContain('Would update ' + join(repo, 'manual', 'index.json'));
      expect(readFileSync(manifestFile(repo), 'utf8')).toBe(before);
    } finally {
      box.cleanup();
    }
  });

  it('reports conflict with pointers and writes nothing', async () => {
    const box = sandbox();
    try {
      const repo = prepareRepo(box.dir);
      expect((await runApp(repo, NOW_1)).code).toBe(0);
      const manifest = readManifest(repo);
      manifest.name = 'Renamed App';
      writeFileSync(manifestFile(repo), JSON.stringify(manifest, null, 2) + '\n');
      const before = readFileSync(manifestFile(repo), 'utf8');

      const result = await runApp(repo, NOW_2, ['--dry-run']);
      expect(result.code).toBe(1);
      expect(result.out.stdout()).toContain('Dry run: no files written');
      expect(result.out.stdout()).toContain('Conflict: ' + manifestFile(repo));
      expect(result.out.stdout()).toContain('/name');
      expect(result.out.stdout()).toContain('re-run with --force to overwrite');
      expect(readFileSync(manifestFile(repo), 'utf8')).toBe(before);
    } finally {
      box.cleanup();
    }
  });
});
