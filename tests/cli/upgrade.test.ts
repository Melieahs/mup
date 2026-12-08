import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readBundleInfo } from '../../src/platform/bundle.js';
import {
  cliSandbox,
  makeNativeRepo,
  runMup,
  sha256File,
  type CliSandbox,
  type NativeRepo,
} from './helpers.js';

// hdiutil/ditto installs run in parallel with the rest of the suite; a 5 s
// default times out under load even though the work itself is healthy.
vi.setConfig({ testTimeout: 20000 });

let sb: CliSandbox;
let repo: NativeRepo;

/** Publish another version in the same throwaway repository (same artifact). */
function bump(
  version: string,
  patch: Record<string, unknown> = {},
  artifactPatch: Record<string, unknown> = {},
): void {
  const artifact = {
    type: 'app',
    format: 'zip',
    url: pathToFileURL(repo.artifactPath).href,
    sha256: sha256File(repo.artifactPath),
    bundleName: 'Hello.app',
    bundleId: 'com.example.hello',
    install: { scope: 'user', dir: '~/Applications' },
    ...artifactPatch,
  };
  const manifest = {
    schemaVersion: 1,
    id: 'hello-cli',
    name: 'Hello CLI',
    version,
    description: 'Temporary CLI fixture package',
    artifacts: [artifact],
    ...patch,
  };
  writeFileSync(repo.manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const index = {
    schemaVersion: 1,
    packages: [{ id: 'hello-cli', name: 'Hello CLI', version, manifest: 'manifests/hello-cli.json' }],
  };
  writeFileSync(repo.indexPath, JSON.stringify(index, null, 2) + '\n');
}

function run(args: string[], input?: string) {
  return runMup(args, input === undefined ? { env: sb.env } : { env: sb.env, input });
}

function installed(): { packages: Record<string, { version: string; hold?: boolean; path: string }> } {
  return JSON.parse(readFileSync(path.join(sb.root, 'state', 'installed.json'), 'utf8')) as {
    packages: Record<string, { version: string; hold?: boolean; path: string }>;
  };
}

beforeEach(() => {
  sb = cliSandbox();
  repo = makeNativeRepo({ id: 'hello-cli', version: '1.0.0' });
  run(['repo', 'add', 'local', '--path', repo.sourcePath]);
  const installed = run(['install', 'hello-cli', '-y']);
  expect(installed.status).toBe(0);
});

afterEach(() => {
  repo.cleanup();
  sb.cleanup();
});

describe('upgrade', () => {
  it('upgrades to the index version, backs up the old bundle and runs the new one', () => {
    bump('2.0.0');
    run(['update']);
    const result = run(['upgrade', '-y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Calculating upgrade... Done');
    expect(result.stdout).toContain('The following packages will be upgraded:');
    expect(result.stdout).toContain('1.0.0 -> 2.0.0');
    expect(result.stdout).toContain('1 upgraded, 0 newly installed, 0 to remove.');
    expect(installed().packages['hello-cli']?.version).toBe('2.0.0');
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '1.0.0', 'Hello.app'))).toBe(true);
    expect(existsSync(path.join(sb.installDir, 'Hello.app'))).toBe(true);
    // The displaced bundle was deleted once the new one was in place.
    expect(readdirSync(sb.installDir).filter((name) => name.startsWith('.mup-replaced-'))).toEqual([]);
    // The backup is short-lived by design; the user is told before autoremove.
    expect(result.stderr).toContain('"mup autoremove" deletes it');
  });

  it('performs a dry run without writing anything', () => {
    bump('2.0.0');
    run(['update']);
    const result = run(['upgrade', '--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Would upgrade hello-cli (1.0.0 -> 2.0.0)');
    expect(result.stdout).toContain('Dry run: nothing was changed.');
    expect(installed().packages['hello-cli']?.version).toBe('1.0.0');
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli'))).toBe(false);
  });

  it('exits 3 for a package that is not installed', () => {
    const result = run(['upgrade', 'no-such-pkg', '-y']);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('not installed');
  });

  it('skips a held package and explains why', () => {
    expect(run(['hold', 'hello-cli']).status).toBe(0);
    expect(installed().packages['hello-cli']?.hold).toBe(true);
    bump('2.0.0');
    run(['update']);
    const result = run(['upgrade', '-y']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('held at 1.0.0');
    expect(installed().packages['hello-cli']?.version).toBe('1.0.0');
  });

  it('skips self-updating and disabled packages', () => {
    bump('2.0.0', { update: { strategy: 'self' } });
    run(['update']);
    const self = run(['upgrade', '-y']);
    expect(self.status).toBe(0);
    expect(self.stderr).toContain('updates itself');
    expect(installed().packages['hello-cli']?.version).toBe('1.0.0');

    bump('2.0.0', { update: { strategy: 'disabled' } });
    run(['update']);
    const disabled = run(['upgrade', '-y']);
    expect(disabled.status).toBe(0);
    expect(disabled.stderr).toContain('updates are disabled');
  });

  it('does not explain a disk version mismatch for self-updating packages', () => {
    const statePath = path.join(sb.root, 'state', 'installed.json');
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
      packages: Record<string, { version: string }>;
    };
    state.packages['hello-cli']!.version = '0.9.0';
    writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');

    bump('2.0.0', { update: { strategy: 'self' } });
    run(['update']);
    const result = run(['upgrade', '-y']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('updates itself');
    // The mismatch is irrelevant: the package is skipped before any comparison.
    expect(result.stderr).not.toContain('on disk is');
  });

  it('folds "already at X" into one summary line unless -v is given', () => {
    const plain = run(['upgrade', '-y']);
    expect(plain.status).toBe(0);
    expect(plain.stderr).toContain('1 package(s) already at the latest version');
    expect(plain.stderr).not.toContain('note: hello-cli: already at');

    const verbose = run(['upgrade', '-y', '-v']);
    expect(verbose.status).toBe(0);
    expect(verbose.stderr).toContain('note: hello-cli: already at 1.0.0');
    expect(verbose.stderr).not.toContain('package(s) already at the latest version');
  });

  it('skips a package that is not in the index', () => {
    // Publish an empty index: the synced index no longer carries hello-cli.
    writeFileSync(
      repo.indexPath,
      JSON.stringify({ schemaVersion: 1, packages: [] }, null, 2) + '\n',
    );
    run(['update']);
    const result = run(['upgrade', 'hello-cli', '-y']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('not in the package index');
  });

  it('--no-backup replaces without keeping a copy', () => {
    bump('2.0.0');
    run(['update']);
    const result = run(['upgrade', '-y', '--no-backup']);
    expect(result.status).toBe(0);
    expect(installed().packages['hello-cli']?.version).toBe('2.0.0');
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli'))).toBe(false);
  });

  it('rolls back the old bundle and record when the new artifact fails verification', () => {
    // Corrupt only the sha256: sync still accepts the format, the upgrade
    // download verification fails after the backup has been taken.
    bump('2.0.0', {}, { sha256: '0'.repeat(64) });
    run(['update']);

    const result = run(['upgrade', '-y']);
    expect(result.status).toBe(4);
    expect(result.stderr).toContain('SHA-256 mismatch');
    expect(installed().packages['hello-cli']?.version).toBe('1.0.0');
    expect(existsSync(path.join(sb.installDir, 'Hello.app'))).toBe(true);
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli', '1.0.0', 'Hello.app'))).toBe(true);
    // A failed run must not print the success summary (t25 F7).
    expect(result.stdout).toContain('0 upgraded, 1 failed.');
    expect(result.stdout).not.toContain('0 upgraded, 0 newly installed');
  });

  it('--json returns the structured upgrade result', () => {
    bump('2.0.0');
    run(['update']);
    const result = run(['upgrade', '-y', '--json']);
    expect(result.status).toBe(0);
    const json = result.json as { ok: boolean; command: string; data: { upgraded: Array<{ id: string; from: string; to: string }> } };
    expect(json.ok).toBe(true);
    expect(json.command).toBe('upgrade');
    expect(json.data.upgraded).toEqual([{ id: 'hello-cli', from: '1.0.0', to: '2.0.0' }]);
  });
});

describe('replace safety', () => {
  it('keeps the old bundle when --no-backup is combined with a bad artifact', () => {
    // --no-backup skips the long-term copy in backups/; it must not skip the
    // in-place safety net that puts the previous bundle back.
    expect(readBundleInfo(path.join(sb.installDir, 'Hello.app')).version).toBe('1.0.0');
    bump('2.0.0', {}, { sha256: '0'.repeat(64) });
    run(['update']);

    const result = run(['upgrade', '-y', '--no-backup']);
    expect(result.status).toBe(4);
    expect(result.stderr).toContain('SHA-256 mismatch');
    expect(installed().packages['hello-cli']?.version).toBe('1.0.0');
    expect(readBundleInfo(path.join(sb.installDir, 'Hello.app')).version).toBe('1.0.0');
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli'))).toBe(false);
    // The displaced bundle was moved back, not left behind as a temp entry.
    const leftovers = readdirSync(sb.installDir).filter((name) => name.startsWith('.mup-replaced-'));
    expect(leftovers).toEqual([]);
  });

  it('refuses a forged bundle version before backing up or downloading', () => {
    const app = path.join(sb.installDir, 'Hello.app');
    const patched = spawnSync('/usr/bin/plutil', [
      '-replace',
      'CFBundleShortVersionString',
      '-string',
      '../../evil',
      path.join(app, 'Contents', 'Info.plist'),
    ]);
    expect(patched.status).toBe(0);
    bump('2.0.0');
    run(['update']);

    const result = run(['upgrade', '-y']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unsafe version');
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli'))).toBe(false);
    expect(existsSync(app)).toBe(true);
    expect(installed().packages['hello-cli']?.version).toBe('1.0.0');
  });

  it('rejects an index version that would escape the backup tree', () => {
    bump('../../evil');
    const update = run(['update']);
    expect([1, 10]).toContain(update.status);
    expect(update.stderr).toContain('invalid repository');
    expect(existsSync(path.join(sb.root, 'backups', 'hello-cli'))).toBe(false);
  });
});

describe('hold / unhold and list', () => {
  it('is idempotent and writes the hold flag', () => {
    expect(run(['hold', 'hello-cli']).status).toBe(0);
    const again = run(['hold', 'hello-cli']);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('0 held, 1 unchanged.');
    expect(installed().packages['hello-cli']?.hold).toBe(true);

    expect(run(['unhold', 'hello-cli']).status).toBe(0);
    expect(installed().packages['hello-cli']?.hold).toBe(false);
    const twice = run(['unhold', 'hello-cli']);
    expect(twice.stdout).toContain('0 unheld, 1 unchanged.');
  });

  it('exits 3 for a package that is not installed', () => {
    expect(run(['hold', 'ghost']).status).toBe(3);
    expect(run(['unhold', 'ghost']).status).toBe(3);
  });

  it('shows held in list and lists upgradable packages', () => {
    run(['hold', 'hello-cli']);
    bump('2.0.0');
    run(['update']);

    const list = run(['list']);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain('held');

    const upgradable = run(['list', '--upgradable']);
    expect(upgradable.status).toBe(0);
    expect(upgradable.stdout).toContain('hello-cli');
    expect(upgradable.stdout).toContain('2.0.0');

    const json = run(['list', '--upgradable', '--json']).json as {
      data: { packages: Array<{ id: string; installed: string; available: string; status: string }> };
    };
    expect(json.data.packages).toEqual([
      { id: 'hello-cli', installed: '1.0.0', available: '2.0.0', status: 'held', source: 'local' },
    ]);
  });

  it('lists nothing when every package is current', () => {
    const result = run(['list', '--upgradable']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('No packages are upgradable');
  });
});
