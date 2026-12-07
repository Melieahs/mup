import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cliSandbox, makeNativeRepo, runMup } from './helpers.js';
import type { CliSandbox, NativeRepo } from './helpers.js';

let sb: CliSandbox | undefined;
let repo: NativeRepo | undefined;

afterEach(() => {
  repo?.cleanup();
  sb?.cleanup();
  repo = undefined;
  sb = undefined;
});

interface SetupOptions {
  purgePaths?: string[];
  uninstallPaths?: string[];
  trash?: boolean;
}

/** Build an isolated repo whose manifest declares the given purge data. */
function setup(options: SetupOptions = {}): { sb: CliSandbox; repo: NativeRepo } {
  const sandbox = cliSandbox();
  const native = makeNativeRepo();
  sb = sandbox;
  repo = native;
  const manifest = JSON.parse(readFileSync(native.manifestPath, 'utf8')) as Record<string, unknown>;
  const purge: Record<string, unknown> = { paths: options.purgePaths ?? [] };
  if (options.trash === false) purge.trash = false;
  manifest.purge = purge;
  if (options.uninstallPaths !== undefined) manifest.uninstall = { paths: options.uninstallPaths };
  writeFileSync(native.manifestPath, JSON.stringify(manifest, null, 2) + String.fromCharCode(10));
  const added = runMup(['repo', 'add', 'local', '--path', native.sourcePath], { env: sandbox.env });
  if (added.status !== 0) throw new Error('fixture repo setup failed: ' + added.stderr);
  const updated = runMup(['update'], { env: sandbox.env });
  if (updated.status !== 0) throw new Error('fixture update failed: ' + updated.stderr);
  return { sb: sandbox, repo: native };
}

function run(args: string[], input?: string) {
  if (sb === undefined) throw new Error('sandbox is not initialized');
  return runMup(args, { env: sb.env, input });
}

function install(): void {
  const result = run(['install', 'hello-cli', '-y']);
  if (result.status !== 0) throw new Error('install setup failed: ' + result.stderr);
}

function appPath(): string {
  if (sb === undefined) throw new Error('sandbox is not initialized');
  return path.join(sb.installDir, 'Hello.app');
}

function dataDir(): string {
  if (sb === undefined) throw new Error('sandbox is not initialized');
  return path.join(sb.home, 'Library', 'Application Support', 'hello-cli');
}

function cacheDir(): string {
  if (sb === undefined) throw new Error('sandbox is not initialized');
  return path.join(sb.home, 'Library', 'Caches', 'hello-cli');
}

function makeData(): void {
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(path.join(dataDir(), 'prefs.json'), '{}');
  mkdirSync(cacheDir(), { recursive: true });
  writeFileSync(path.join(cacheDir(), 'cache.bin'), 'cache');
}

function trashListing(): string[] {
  if (sb === undefined) throw new Error('sandbox is not initialized');
  const trash = path.join(sb.home, '.Trash');
  if (!existsSync(trash)) return [];
  return readdirSync(trash);
}

function stateFile(): string {
  if (sb === undefined) throw new Error('sandbox is not initialized');
  return path.join(sb.root, 'state', 'installed.json');
}

function pendingFile(): string {
  if (sb === undefined) throw new Error('sandbox is not initialized');
  return path.join(sb.root, 'state', 'purge-pending.json');
}

function forgetInstalled(id: string): void {
  const state = JSON.parse(readFileSync(stateFile(), 'utf8')) as { packages: Record<string, unknown> };
  delete state.packages[id];
  writeFileSync(stateFile(), JSON.stringify(state));
}

function writePendingJournal(paths: string[], trash = true): void {
  const file = pendingFile();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({ schemaVersion: 1, id: 'hello-cli', version: '1.0.0', paths, trash }, null, 2) + '\n',
  );
}

function repoManifestPath(): string {
  if (sb === undefined) throw new Error('sandbox is not initialized');
  return path.join(sb.root, 'repos', 'local', 'manifests', 'hello-cli.json');
}

describe('purge', () => {
  it('removes the app and moves the declared data to the Trash', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli', '~/Library/Caches/hello-cli'] });
    install();
    makeData();

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Purging hello-cli (1.0.0)');
    expect(result.stdout).toContain('App:');
    expect(result.stdout).toContain('Data:');
    expect(result.stdout).toContain('Removed ' + appPath());
    expect(existsSync(appPath())).toBe(false);
    expect(existsSync(dataDir())).toBe(false);
    expect(existsSync(cacheDir())).toBe(false);
    const trashed = trashListing();
    expect(trashed).toHaveLength(2);
    expect(trashed.some((name) => name === 'hello-cli')).toBe(true);
    // The second path has the same basename, so it gets a timestamp suffix.
    expect(trashed.some((name) => /^hello-cli\.\d{8}-\d{6}/.test(name))).toBe(true);
    expect(existsSync(path.join(sb!.root, 'locks', 'state.lock'))).toBe(false);
    expect(existsSync(stateFile())).toBe(true);
    expect(readFileSync(stateFile(), 'utf8')).not.toContain('hello-cli');
    expect(run(['list']).stdout).not.toContain('hello-cli');
  }, 30_000);

  it('rejects declared paths outside $HOME and the /Library allow-list', () => {
    setup();
    install();
    const manifest = JSON.parse(readFileSync(repoManifestPath(), 'utf8')) as Record<string, unknown>;
    manifest.purge = { paths: ['/tmp/outside-mup-purge'] };
    writeFileSync(repoManifestPath(), JSON.stringify(manifest, null, 2) + String.fromCharCode(10));

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('refusing to purge unsafe path');
    expect(result.stderr).toContain('/tmp/outside-mup-purge');
    expect(existsSync(appPath())).toBe(true);

    const json = run(['purge', 'hello-cli', '-y', '--json']);
    expect(json.status).toBe(1);
    const payload = json.json as Record<string, unknown>;
    expect(payload.ok).toBe(false);
    expect(String((payload.error as Record<string, unknown>).message)).toContain('refusing to purge unsafe path');
  }, 30_000);

  it('rejects traversal and system paths', () => {
    setup();
    install();
    const home = sb!.home;
    for (const dangerous of [
      '/etc/hosts',
      '~/Library/../.ssh',
      '/System/Library/foo',
      '/',
      home,
      '/Library/Application Support',
      '/Library/Caches',
    ]) {
      const manifest = JSON.parse(readFileSync(repoManifestPath(), 'utf8')) as Record<string, unknown>;
      manifest.purge = { paths: [dangerous] };
      writeFileSync(repoManifestPath(), JSON.stringify(manifest, null, 2) + String.fromCharCode(10));
      const result = run(['purge', 'hello-cli', '-y']);
      expect(result.status, dangerous).toBe(1);
      expect(result.stderr, dangerous).toContain('refusing to purge unsafe path');
    }
    expect(existsSync(appPath())).toBe(true);
  }, 30_000);

  it('performs a dry run without changing anything', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();

    const human = run(['purge', 'hello-cli', '--dry-run']);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('Would remove ' + appPath());
    expect(human.stdout).toContain('Would trash ' + dataDir());
    expect(human.stdout).toContain('Dry run: nothing was changed.');

    const result = run(['purge', 'hello-cli', '--dry-run', '--json']);
    expect(result.status).toBe(0);
    expect(result.json).toBeTypeOf('object');
    const payload = result.json as Record<string, unknown>;
    expect((payload.data as Record<string, unknown>).dryRun).toBe(true);
    expect(existsSync(appPath())).toBe(true);
    expect(existsSync(dataDir())).toBe(true);
    expect(readFileSync(stateFile(), 'utf8')).toContain('hello-cli');
  }, 30_000);

  it('aborts on EOF without touching any path', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();

    const declined = run(['purge', 'hello-cli'], 'n\n');
    expect(declined.status).toBe(5);
    expect(declined.stderr).toContain('will be purged');
    expect(existsSync(appPath())).toBe(true);
    expect(existsSync(dataDir())).toBe(true);

    const result = run(['purge', 'hello-cli'], '');
    expect(result.status).toBe(5);
    expect(result.stderr).toContain('will be purged');
    expect(existsSync(appPath())).toBe(true);
    expect(existsSync(dataDir())).toBe(true);
    expect(readFileSync(stateFile(), 'utf8')).toContain('hello-cli');
  }, 30_000);

  it('exits 3 when the package is not installed', () => {
    setup();
    const result = run(['purge', 'no-such-package', '-y']);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('is not installed');
    expect(existsSync(stateFile())).toBe(false);
  });

  it('exits 10 for a partial failure and names every failed path', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();
    // A plain file blocks ~/.Trash, so the data move fails while the app removal works.
    writeFileSync(path.join(sb!.home, '.Trash'), 'not a directory');

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(10);
    expect(result.stderr).toContain('failed to trash');
    expect(result.stderr).toContain(dataDir());
    // Review F13: the failure is reported once, not once per phase (the errno
    // text repeats the path, so count the error lines instead).
    expect(result.stderr.split('error: ').length - 1).toBe(1);
    expect(existsSync(appPath())).toBe(false);
    expect(existsSync(dataDir())).toBe(true);
  }, 30_000);

  it('exits 10 when one of several packages is not installed', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();

    const result = run(['purge', 'hello-cli', 'no-such-package', '-y']);
    expect(result.status).toBe(10);
    expect(result.stdout).toContain('Purging hello-cli');
    expect(result.stderr).toContain('no-such-package');
    expect(existsSync(appPath())).toBe(false);
  }, 30_000);

  it('exposes the purge structure in --json', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();

    const result = run(['purge', 'hello-cli', '-y', '--json']);
    expect(result.status).toBe(0);
    const payload = result.json as Record<string, unknown>;
    expect(payload.ok).toBe(true);
    expect(payload.command).toBe('purge');
    const data = payload.data as Record<string, unknown>;
    const purged = data.purged as Array<Record<string, unknown>>;
    expect(purged).toHaveLength(1);
    expect(purged[0].id).toBe('hello-cli');
    const app = purged[0].app as Record<string, unknown>;
    expect(app.path).toBe(appPath());
    expect(app.action).toBe('removed');
    const entries = purged[0].data as Array<Record<string, unknown>>;
    expect(entries).toHaveLength(1);
    expect(entries[0].path).toBe(dataDir());
    expect(entries[0].action).toBe('trashed');
    expect(data.failed).toEqual([]);
  }, 30_000);

  it('deletes the data directly when the manifest sets purge.trash=false', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'], trash: false });
    install();
    makeData();

    const result = run(['purge', 'hello-cli', '-y', '--json']);
    expect(result.status).toBe(0);
    expect(existsSync(dataDir())).toBe(false);
    expect(existsSync(path.join(sb!.home, '.Trash', 'hello-cli'))).toBe(false);
    const payload = result.json as Record<string, unknown>;
    const purged = (payload.data as Record<string, unknown>).purged as Array<Record<string, unknown>>;
    const entries = purged[0].data as Array<Record<string, unknown>>;
    expect(entries[0].action).toBe('removed');
  }, 30_000);

  it('keeps the data with --keep-user-data', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();

    const result = run(['purge', 'hello-cli', '--keep-user-data', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Kept: ' + dataDir());
    expect(existsSync(appPath())).toBe(false);
    expect(existsSync(dataDir())).toBe(true);
    expect(readFileSync(stateFile(), 'utf8')).not.toContain('hello-cli');
  }, 30_000);

  it('reports kept data paths with the kept action', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();

    const dry = run(['purge', 'hello-cli', '--keep-user-data', '--dry-run', '--json']);
    expect(dry.status).toBe(0);
    const dryData = (dry.json as Record<string, unknown>).data as Record<string, unknown>;
    const dryEntries = (dryData.purged as Array<Record<string, unknown>>)[0].data as Array<Record<string, unknown>>;
    expect(dryEntries[0].action).toBe('kept');

    const result = run(['purge', 'hello-cli', '--keep-user-data', '-y', '--json']);
    expect(result.status).toBe(0);
    const data = (result.json as Record<string, unknown>).data as Record<string, unknown>;
    expect(data.kept).toContain(dataDir());
    const entries = (data.purged as Array<Record<string, unknown>>)[0].data as Array<Record<string, unknown>>;
    expect(entries[0].action).toBe('kept');
    expect(existsSync(dataDir())).toBe(true);
  }, 30_000);

  it('rejects a declared path that escapes $HOME through a symlink', () => {
    setup();
    install();
    const outside = mkdtempSync(path.join(tmpdir(), 'mup-purge-outside-'));
    try {
      const external = path.join(outside, 'child');
      mkdirSync(external, { recursive: true });
      writeFileSync(path.join(external, 'secret.txt'), 'keep me');
      const support = path.join(sb!.home, 'Library', 'Application Support');
      mkdirSync(support, { recursive: true });
      symlinkSync(outside, path.join(support, 'link'), 'dir');
      const manifest = JSON.parse(readFileSync(repoManifestPath(), 'utf8')) as Record<string, unknown>;
      manifest.purge = { paths: ['~/Library/Application Support/link/child'] };
      writeFileSync(repoManifestPath(), JSON.stringify(manifest, null, 2) + '\n');

      const result = run(['purge', 'hello-cli', '-y']);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('refusing to purge unsafe path');
      expect(result.stderr).toContain('symlink escape');
      expect(existsSync(path.join(external, 'secret.txt'))).toBe(true);
      expect(existsSync(appPath())).toBe(true);
      expect(existsSync(pendingFile())).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  }, 30_000);

  it('accepts a symlink that still resolves inside $HOME', () => {
    setup();
    install();
    const support = path.join(sb!.home, 'Library', 'Application Support');
    const real = path.join(support, 'real-data');
    mkdirSync(path.join(real, 'child'), { recursive: true });
    writeFileSync(path.join(real, 'child', 'file.txt'), 'x');
    symlinkSync(real, path.join(support, 'alias'), 'dir');
    const manifest = JSON.parse(readFileSync(repoManifestPath(), 'utf8')) as Record<string, unknown>;
    manifest.purge = { paths: ['~/Library/Application Support/alias/child'] };
    writeFileSync(repoManifestPath(), JSON.stringify(manifest, null, 2) + '\n');

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(existsSync(path.join(real, 'child'))).toBe(false);
    expect(existsSync(appPath())).toBe(false);
    expect(trashListing()).toContain('child');
  }, 30_000);

  it('resumes an interrupted purge from the pending journal', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();
    writePendingJournal([dataDir()]);

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Resumed interrupted purge for hello-cli');
    expect(result.stderr).toContain('resuming an interrupted purge');
    expect(existsSync(dataDir())).toBe(false);
    expect(existsSync(pendingFile())).toBe(false);
    expect(existsSync(appPath())).toBe(false);
  }, 30_000);

  it('does not resume the journal during --dry-run', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();
    writePendingJournal([dataDir()]);

    const result = run(['purge', 'hello-cli', '--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Would resume interrupted purge for hello-cli');
    expect(result.stdout).toContain('Dry run: nothing was changed.');
    // Review R2-1: a dry run must not delete/move the journalled data.
    expect(existsSync(dataDir())).toBe(true);
    expect(existsSync(pendingFile())).toBe(true);
    expect(existsSync(appPath())).toBe(true);
  }, 30_000);

  it('holds the journal when --keep-user-data asks to keep the data', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();
    writePendingJournal([dataDir()]);

    const result = run(['purge', 'hello-cli', '--keep-user-data', '-y']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('is on hold because of --keep-user-data');
    expect(existsSync(dataDir())).toBe(true);
    expect(existsSync(pendingFile())).toBe(true);
  }, 30_000);

  it('finishes the journal even after the installed record is gone', () => {
    setup();
    install();
    makeData();
    // Simulate a crash after the app and its record were removed.
    rmSync(appPath(), { recursive: true, force: true });
    const state = JSON.parse(readFileSync(stateFile(), 'utf8')) as { packages: Record<string, unknown> };
    delete state.packages['hello-cli'];
    writeFileSync(stateFile(), JSON.stringify(state));
    writePendingJournal([dataDir()]);

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain('is not installed');
    expect(existsSync(dataDir())).toBe(false);
    expect(existsSync(pendingFile())).toBe(false);
  }, 30_000);

  it('exits 0 with a success summary when the interrupted record is gone', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();
    // Simulate a crash after the app and its installed.json record were removed.
    rmSync(appPath(), { recursive: true, force: true });
    forgetInstalled('hello-cli');
    writePendingJournal([dataDir()]);

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Resumed interrupted purge for hello-cli');
    expect(result.stdout).toContain('Purged 1 package(s)');
    expect(result.stderr).not.toContain('is not installed');
    expect(existsSync(dataDir())).toBe(false);
    expect(existsSync(pendingFile())).toBe(false);
  }, 30_000);

  it('keeps exit 3 for a package that was never installed and has no journal', () => {
    setup();
    expect(existsSync(pendingFile())).toBe(false);
    const result = run(['purge', 'never-installed', '-y']);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('package "never-installed" is not installed');
  });

  it('exits 0 for a journal whose package was never installed', () => {
    setup();
    makeData();
    writePendingJournal([dataDir()]);

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Resumed interrupted purge for hello-cli');
    expect(result.stdout).toContain('Purged 1 package(s)');
    expect(result.stderr).not.toContain('is not installed');
    expect(existsSync(dataDir())).toBe(false);
    expect(existsSync(pendingFile())).toBe(false);
  }, 30_000);

  it('exits 10 and journals only the failed paths when recovery cannot finish', () => {
    setup();
    makeData();
    const unsafe = path.join(sb!.home, 'Documents', 'keep-me');
    mkdirSync(unsafe, { recursive: true });
    writeFileSync(path.join(unsafe, 'keep.txt'), 'keep me');
    writePendingJournal([dataDir(), unsafe]);

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(10);
    expect(result.stdout).toContain('Resumed interrupted purge for hello-cli');
    expect(result.stderr).toContain('hint:');
    expect(existsSync(dataDir())).toBe(false);
    expect(existsSync(unsafe)).toBe(true);
    const journal = JSON.parse(readFileSync(pendingFile(), 'utf8')) as { paths: string[] };
    expect(journal.paths).toEqual([unsafe]);
  }, 30_000);

  it('includes a resumed recordless package in the --json purged array', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli'] });
    install();
    makeData();
    rmSync(appPath(), { recursive: true, force: true });
    forgetInstalled('hello-cli');
    writePendingJournal([dataDir()]);

    const result = run(['purge', 'hello-cli', '-y', '--json']);
    expect(result.status).toBe(0);
    const payload = result.json as Record<string, unknown>;
    expect(payload.ok).toBe(true);
    const data = payload.data as Record<string, unknown>;
    const purged = data.purged as Array<Record<string, unknown>>;
    expect(purged.some((entry) => entry.id === 'hello-cli')).toBe(true);
  }, 30_000);

  it('rejects broad $HOME locations that are not Library or hidden trees', () => {
    setup();
    install();
    // Review R2-2: inside $HOME only ~/Library/<name> and ~/.<dir>/<name>.
    const rejected: { declared: string; absolute: string; file?: boolean }[] = [
      { declared: '~/Documents/secret', absolute: path.join(sb!.home, 'Documents', 'secret') },
      { declared: '~/Desktop/x', absolute: path.join(sb!.home, 'Desktop', 'x') },
      { declared: '~/.ssh', absolute: path.join(sb!.home, '.ssh') },
      { declared: '~/.zshrc', absolute: path.join(sb!.home, '.zshrc'), file: true },
    ];
    for (const item of rejected) {
      if (item.file === true) {
        writeFileSync(item.absolute, 'keep me');
      } else {
        mkdirSync(item.absolute, { recursive: true });
        writeFileSync(path.join(item.absolute, 'keep.txt'), 'keep me');
      }
      const manifest = JSON.parse(readFileSync(repoManifestPath(), 'utf8')) as Record<string, unknown>;
      manifest.purge = { paths: [item.declared] };
      writeFileSync(repoManifestPath(), JSON.stringify(manifest, null, 2) + '\n');

      const result = run(['purge', 'hello-cli', '-y']);
      expect(result.status, item.declared).toBe(1);
      expect(result.stderr, item.declared).toContain('refusing to purge unsafe path');
      expect(result.stderr, item.declared).toContain('inside $HOME only');
      expect(existsSync(item.absolute), item.declared).toBe(true);
    }

    // ~/Library itself is a container, never a purge target.
    const manifest = JSON.parse(readFileSync(repoManifestPath(), 'utf8')) as Record<string, unknown>;
    manifest.purge = { paths: ['~/Library'] };
    writeFileSync(repoManifestPath(), JSON.stringify(manifest, null, 2) + '\n');
    const library = run(['purge', 'hello-cli', '-y']);
    expect(library.status).toBe(1);
    expect(library.stderr).toContain('inside $HOME only');
    expect(existsSync(appPath())).toBe(true);
  }, 30_000);

  it('accepts hidden trees with two segments and ~/Library subtrees', () => {
    setup({ purgePaths: ['~/Library/Application Support/hello-cli', '~/.config/hello-cli'] });
    install();
    makeData();
    const hidden = path.join(sb!.home, '.config', 'hello-cli');
    mkdirSync(hidden, { recursive: true });
    writeFileSync(path.join(hidden, 'config.json'), '{}');

    const result = run(['purge', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(existsSync(dataDir())).toBe(false);
    expect(existsSync(hidden)).toBe(false);
    expect(existsSync(appPath())).toBe(false);
  }, 30_000);

  it('rejects wildcard declarations instead of expanding them', () => {
    setup();
    install();
    for (const wildcard of ['~/Library/Application Support/*', '~/Library/Caches/hello-?']) {
      const manifest = JSON.parse(readFileSync(repoManifestPath(), 'utf8')) as Record<string, unknown>;
      manifest.purge = { paths: [wildcard] };
      writeFileSync(repoManifestPath(), JSON.stringify(manifest, null, 2) + '\n');
      const result = run(['purge', 'hello-cli', '-y']);
      expect(result.status, wildcard).toBe(1);
      expect(result.stderr, wildcard).toContain('wildcards are not supported');
      expect(existsSync(appPath()), wildcard).toBe(true);
    }
  }, 30_000);

  it('cleans the standard per-bundle Library locations', () => {
    setup();
    install();
    const containers = path.join(sb!.home, 'Library', 'Containers', 'com.example.hello');
    mkdirSync(containers, { recursive: true });
    writeFileSync(path.join(containers, 'data.bin'), 'x');

    const result = run(['purge', 'hello-cli', '-y', '--json']);
    expect(result.status).toBe(0);
    expect(existsSync(containers)).toBe(false);
    const data = (result.json as Record<string, unknown>).data as Record<string, unknown>;
    const entries = (data.purged as Array<Record<string, unknown>>)[0].data as Array<Record<string, unknown>>;
    expect(entries.some((entry) => entry.path === containers && entry.action === 'trashed')).toBe(true);
    // Derived locations that do not exist are not listed at all.
    expect(entries.some((entry) => String(entry.path).includes('HTTPStorages'))).toBe(false);
  }, 30_000);

  it('ignores per-bundle Library locations that do not exist', () => {
    setup();
    install();
    const result = run(['purge', 'hello-cli', '-y', '--json']);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const data = (result.json as Record<string, unknown>).data as Record<string, unknown>;
    const entries = (data.purged as Array<Record<string, unknown>>)[0].data as Array<Record<string, unknown>>;
    const derivedMarker = ['Library/Containers/', 'Library/HTTPStorages/', 'Library/Saved Application State/'];
    expect(entries.some((entry) => derivedMarker.some((marker) => String(entry.path).includes(marker)))).toBe(false);
    // The declared data path is still cleaned; only the nonexistent derived
    // locations are skipped silently.
    expect(existsSync(dataDir())).toBe(false);
  }, 30_000);
});
