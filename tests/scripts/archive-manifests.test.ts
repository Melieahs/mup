/**
 * archive-manifests.mjs suite (docs/repo-design.md §10).
 *
 * Runs the script as a subprocess against temp source/archive trees: first-run
 * archiving, byte-level idempotency, newest-first ordering, bad-JSON isolation,
 * history retention after upstream deletions, first-content preservation and
 * the index contract.
 */
import { execFile as execFileCb } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFileCb);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'archive-manifests.mjs');
const NOW1 = '2026-12-08T00:00:00Z';
const NOW2 = '2026-12-09T00:00:00Z';

interface RunResult {
  code: number;
  out: string;
  err: string;
}

interface Workspace {
  root: string;
  source: string;
  archive: string;
}

async function runArchive(args: string[]): Promise<RunResult> {
  try {
    const res = await execFileAsync('node', [SCRIPT, ...args]);
    return { code: 0, out: res.stdout, err: res.stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failure.code === 'number' ? failure.code : -1,
      out: failure.stdout ?? '',
      err: failure.stderr ?? '',
    };
  }
}

function workspace(label: string): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), 'mup-archive-' + label + '-'));
  const source = path.join(root, 'source');
  mkdirSync(path.join(source, 'manifests'), { recursive: true });
  return { root, source, archive: path.join(root, 'archive') };
}

function manifest(id: string, version: string, name = id): Record<string, unknown> {
  return { schemaVersion: 1, id, name, version };
}

function writeManifest(ws: Workspace, fileName: string, value: unknown): string {
  const file = path.join(ws.source, 'manifests', fileName);
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
  return file;
}

function readJson(file: string): any {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Map of relative path -> sha256 for every file below dir. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (current: string, prefix: string): void => {
    for (const name of readdirSync(current).sort()) {
      const full = path.join(current, name);
      if (statSync(full).isDirectory()) walk(full, prefix + name + '/');
      else out.set(prefix + name, sha256(full));
    }
  };
  if (existsSync(dir)) walk(dir, '');
  return out;
}

function run(ws: Workspace, now: string): Promise<RunResult> {
  return runArchive(['--source', ws.source, '--archive', ws.archive, '--now', now]);
}

describe('archive-manifests', () => {
  it('first run archives every source manifest and writes the index', async () => {
    const ws = workspace('first');
    const firefoxFile = writeManifest(ws, 'firefox.json', manifest('firefox', '141.0.3', 'Firefox'));
    writeManifest(ws, 'vlc.json', manifest('vlc', '3.0.20.1', 'VLC'));

    const res = await run(ws, NOW1);
    expect(res.code).toBe(0);
    expect(res.out).toContain('archived=2');
    expect(res.out).toContain('unchanged=0');
    expect(res.out).toContain('skipped=0');
    expect(res.out).toContain('indexEntries=2');

    const archivedFirefox = path.join(ws.archive, 'manifests', 'firefox', '141.0.3.json');
    expect(existsSync(archivedFirefox)).toBe(true);
    expect(readFileSync(archivedFirefox).equals(readFileSync(firefoxFile))).toBe(true);

    const index = readJson(path.join(ws.archive, 'index.json'));
    expect(index.schemaVersion).toBe(1);
    expect(index.generatedAt).toBe('2026-12-08T00:00:00.000Z');
    expect(index.packages).toEqual([
      { id: 'firefox', versions: ['141.0.3'] },
      { id: 'vlc', versions: ['3.0.20.1'] },
    ]);
  });

  it('is idempotent: a second run keeps every byte and the old generatedAt', async () => {
    const ws = workspace('idem');
    writeManifest(ws, 'firefox.json', manifest('firefox', '141.0.3'));
    writeManifest(ws, 'vlc.json', manifest('vlc', '3.0.20.1'));
    await run(ws, NOW1);
    const before = snapshot(ws.archive);

    const res = await run(ws, NOW2);
    expect(res.code).toBe(0);
    expect(res.out).toContain('archived=0');
    expect(res.out).toContain('unchanged=2');
    expect(res.out).toContain('generatedAt=2026-12-08T00:00:00.000Z');
    expect(snapshot(ws.archive)).toEqual(before);
  });

  it('orders versions newest-first with numeric segment comparison', async () => {
    const ws = workspace('order');
    const versions = ['1.0.0', '1.2.0', '1.10.0', '2024.10.1', 'v2.0.0'];
    versions.forEach((version, i) => writeManifest(ws, 'app-' + i + '.json', manifest('app', version)));

    const res = await run(ws, NOW1);
    expect(res.code).toBe(0);
    const index = readJson(path.join(ws.archive, 'index.json'));
    expect(index.packages).toEqual([
      { id: 'app', versions: ['2024.10.1', 'v2.0.0', '1.10.0', '1.2.0', '1.0.0'] },
    ]);
  });

  it('skips unparseable manifests, counts them, and keeps going', async () => {
    const ws = workspace('bad');
    writeManifest(ws, 'good.json', manifest('good', '1.0.0'));
    writeFileSync(path.join(ws.source, 'manifests', 'broken.json'), 'not json');
    writeManifest(ws, 'no-version.json', { schemaVersion: 1, id: 'no-version' });
    writeManifest(ws, 'escape.json', { schemaVersion: 1, id: '../escape', version: '1.0.0' });

    const res = await run(ws, NOW1);
    expect(res.code).toBe(0);
    expect(res.out).toContain('archived=1');
    expect(res.out).toContain('skipped=3');
    expect(res.err).toContain('broken.json');
    expect(res.err).toContain('escape.json');
    expect(existsSync(path.join(ws.archive, 'manifests', 'good', '1.0.0.json'))).toBe(true);
    expect(readdirSync(path.join(ws.archive, 'manifests'))).toEqual(['good']);
    expect(existsSync(path.join(ws.root, 'escape'))).toBe(false);
  });

  it('keeps history after the source drops a package and publishes a new version', async () => {
    const ws = workspace('history');
    writeManifest(ws, 'firefox.json', manifest('firefox', '141.0.3'));
    writeManifest(ws, 'vlc.json', manifest('vlc', '3.0.20.1'));
    await run(ws, NOW1);

    rmSource(ws, 'vlc.json');
    writeManifest(ws, 'firefox.json', manifest('firefox', '142.0.0'));
    const res = await run(ws, NOW2);
    expect(res.code).toBe(0);
    expect(res.out).toContain('archived=1');
    expect(res.out).toContain('unchanged=0');

    expect(existsSync(path.join(ws.archive, 'manifests', 'vlc', '3.0.20.1.json'))).toBe(true);
    expect(existsSync(path.join(ws.archive, 'manifests', 'firefox', '141.0.3.json'))).toBe(true);
    const index = readJson(path.join(ws.archive, 'index.json'));
    expect(index.packages).toEqual([
      { id: 'firefox', versions: ['142.0.0', '141.0.3'] },
      { id: 'vlc', versions: ['3.0.20.1'] },
    ]);
    expect(index.generatedAt).toBe('2026-12-09T00:00:00.000Z');
  });

  it('never overwrites the first archived bytes of an id@version', async () => {
    const ws = workspace('preserve');
    writeManifest(ws, 'app.json', manifest('app', '1.0.0', 'Original Name'));
    await run(ws, NOW1);
    const target = path.join(ws.archive, 'manifests', 'app', '1.0.0.json');
    const original = readFileSync(target);

    writeManifest(ws, 'app.json', manifest('app', '1.0.0', 'Renamed'));
    const res = await run(ws, NOW2);
    expect(res.code).toBe(0);
    expect(res.out).toContain('archived=0');
    expect(res.out).toContain('unchanged=1');
    expect(readFileSync(target).equals(original)).toBe(true);
    expect(readJson(target).name).toBe('Original Name');
  });

  it('rebuilds a deleted index from the archive tree', async () => {
    const ws = workspace('reindex');
    writeManifest(ws, 'app.json', manifest('app', '1.0.0'));
    await run(ws, NOW1);
    rmSourceFile(path.join(ws.archive, 'index.json'));

    const res = await run(ws, NOW2);
    expect(res.code).toBe(0);
    expect(res.out).toContain('archived=0');
    expect(res.out).toContain('unchanged=1');
    const index = readJson(path.join(ws.archive, 'index.json'));
    expect(index.packages).toEqual([{ id: 'app', versions: ['1.0.0'] }]);
    expect(index.generatedAt).toBe('2026-12-09T00:00:00.000Z');
  });

  it('stamps generatedAt with the current time when --now is omitted', async () => {
    const ws = workspace('now');
    writeManifest(ws, 'app.json', manifest('app', '1.0.0'));
    const res = await runArchive(['--source', ws.source, '--archive', ws.archive]);
    expect(res.code).toBe(0);
    const index = readJson(path.join(ws.archive, 'index.json'));
    expect(typeof index.generatedAt).toBe('string');
    expect(new Date(index.generatedAt).toISOString()).toBe(index.generatedAt);
    expect(Date.now() - Date.parse(index.generatedAt)).toBeLessThan(60_000);
  });

  it('rejects a run without --source/--archive and documents usage in --help', async () => {
    const missing = await runArchive([]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('both --source and --archive are required');

    const help = await runArchive(['--help']);
    expect(help.code).toBe(0);
    expect(help.out).toContain('--source <dir>');
    expect(help.out).toContain('--archive <dir>');
  });
});

function rmSource(ws: Workspace, fileName: string): void {
  rmSourceFile(path.join(ws.source, 'manifests', fileName));
}

function rmSourceFile(file: string): void {
  rmSync(file);
}
