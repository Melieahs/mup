import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cliSandbox, makeNativeRepo, runMup } from './helpers.js';
import type { CliSandbox, NativeRepo } from './helpers.js';

// doctor performs one network probe with a 5s timeout; keep the default 5s test budget out of the way.
vi.setConfig({ testTimeout: 30_000 });

let sb: CliSandbox;
let repos: NativeRepo[];

beforeEach(() => {
  sb = cliSandbox();
  repos = [];
});

afterEach(() => {
  for (const repo of repos) repo.cleanup();
  sb.cleanup();
});

function run(args: string[]) {
  return runMup(args, { env: sb.env });
}

function writeConfig(text: string): void {
  mkdirSync(sb.root, { recursive: true });
  writeFileSync(path.join(sb.root, 'config.json'), text);
}

function writeConfigObject(value: unknown): void {
  writeConfig(JSON.stringify(value, null, 2) + String.fromCharCode(10));
}

function lastLine(text: string): string {
  const lines = text.trimEnd().split(String.fromCharCode(10));
  return lines[lines.length - 1] ?? '';
}

const SUMMARY = /^\d+ passed, \d+ warnings, \d+ failed$/;

describe('mup doctor', () => {
  it('reports a clean environment as all PASS and only creates the data dir', () => {
    const result = run(['doctor']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[PASS] data directory:');
    expect(result.stdout).toContain('[PASS] config:');
    expect(result.stdout).toContain('[PASS] sources:');
    expect(result.stdout).toContain('[PASS] lock:');
    expect(result.stdout).toContain('[PASS] disk space:');
    expect(result.stdout).toContain('[PASS] tools:');
    expect(result.stdout).toContain('[PASS] installed state:');
    expect(result.stdout).toContain('[PASS] cache: 0 B');
    expect(result.stdout).not.toContain('[WARN]');
    expect(result.stdout).not.toContain('[FAIL]');
    expect(lastLine(result.stdout)).toBe('8 passed, 0 warnings, 0 failed');
    // The data dir is the only thing doctor may create.
    expect(existsSync(sb.root)).toBe(true);
    expect(existsSync(path.join(sb.root, 'cache'))).toBe(false);
    expect(existsSync(path.join(sb.root, 'state'))).toBe(false);
  });

  it('fails on a corrupt config.json with a readable message and a hint', () => {
    writeConfig('{ not json');
    const result = run(['doctor']);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[FAIL] config:');
    expect(result.stdout).toContain('corrupt config file');
    // Review F12: the FAIL detail names the actual parse error.
    expect(result.stdout).toMatch(/JSON at position|Unexpected token|not valid JSON/);
    expect(result.stdout).toContain('  hint:');
    expect(result.stdout).not.toContain('SyntaxError');
    expect(result.stdout).not.toContain('    at ');
    expect(lastLine(result.stdout)).toMatch(/1 failed$/);
  });

  it('puts the config parse reason in the --json detail too', () => {
    writeConfig('{ nope');
    const result = run(['--json', 'doctor']);
    expect(result.status).toBe(1);
    const payload = result.json as {
      ok: boolean;
      data: { checks: { name: string; status: string; detail: string; hint?: string }[] };
    };
    // doctor reports a failing check as data with exit 1, so the envelope stays ok:true.
    expect(payload.ok).toBe(true);
    const config = payload.data.checks.find((check) => check.name === 'config');
    expect(config?.status).toBe('FAIL');
    expect(config?.detail).toMatch(/JSON at position|Unexpected token|not valid JSON/);
    expect(config?.hint).toContain('fix or delete');
  });

  it('fails when a registered local source lost its index.json', () => {
    const repo = makeNativeRepo();
    repos.push(repo);
    expect(run(['repo', 'add', 'local', '--path', repo.sourcePath]).status).toBe(0);
    rmSync(repo.indexPath, { force: true });
    const result = run(['doctor']);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[FAIL] source local:');
    expect(result.stdout).toContain('index.json');
    expect(lastLine(result.stdout)).toMatch(/1 failed$/);
  });

  it('warns for an unreachable https source and still exits 0', () => {
    writeConfigObject({
      schemaVersion: 1,
      install: { dir: '~/Applications' },
      repos: [{ name: 'offline', kind: 'native', path: 'https://127.0.0.1:1/missing' }],
    });
    const result = run(['doctor']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[WARN] source offline:');
    expect(result.stdout).toContain('unreachable');
    expect(result.stdout).not.toContain('[FAIL]');
    expect(lastLine(result.stdout)).toMatch(/0 failed$/);
  });

  it('warns about a stale lock whose pid is gone', () => {
    const lockFile = path.join(sb.root, 'locks', 'state.lock');
    mkdirSync(path.dirname(lockFile), { recursive: true });
    writeFileSync(
      lockFile,
      JSON.stringify({ pid: 999999, command: 'install', startedAt: '2024-01-01T00:00:00.000Z' }) +
        String.fromCharCode(10),
    );
    const result = run(['doctor']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[WARN] lock:');
    expect(result.stdout).toContain('999999');
    expect(result.stdout).toContain('stale lock');
    expect(lastLine(result.stdout)).toMatch(/0 failed$/);
  });

  it('prints the cache size in human units', () => {
    const cacheDir = path.join(sb.root, 'cache');
    mkdirSync(path.join(cacheDir, 'nested'), { recursive: true });
    writeFileSync(path.join(cacheDir, 'a.zip'), Buffer.alloc(1024 * 1024));
    writeFileSync(path.join(cacheDir, 'nested', 'b.dmg'), Buffer.alloc(1536 * 1024));
    const result = run(['doctor']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[PASS] cache: 2.5 MB');
  });

  it('warns when an installed record points at a missing bundle', () => {
    mkdirSync(path.join(sb.root, 'state'), { recursive: true });
    writeFileSync(
      path.join(sb.root, 'state', 'installed.json'),
      JSON.stringify({
        schemaVersion: 1,
        packages: {
          ghost: {
            version: '1.0.0',
            source: 'local',
            installedAt: '2024-01-01T00:00:00.000Z',
            path: path.join(sb.installDir, 'Ghost.app'),
            artifactIndex: 0,
          },
        },
      }) + String.fromCharCode(10),
    );
    const result = run(['doctor']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[WARN] installed state:');
    expect(result.stdout).toContain('missing');
    expect(lastLine(result.stdout)).toMatch(/0 failed$/);
  });

  it('reports unmanaged bundles as PASS detail, not a WARN', () => {
    const stray = path.join(sb.installDir, 'Stray.app');
    mkdirSync(stray, { recursive: true });
    const result = run(['doctor']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[PASS] installed state:');
    expect(result.stdout).toContain('1 bundle(s) in ' + sb.installDir + ' are not managed by mup');
    expect(result.stdout).not.toContain('[WARN]');
    expect(lastLine(result.stdout)).toMatch(/0 failed$/);
  });

  it('emits checks and a summary as JSON', () => {
    const result = run(['--json', 'doctor']);
    expect(result.status).toBe(0);
    const payload = result.json as {
      ok: boolean;
      command: string;
      data: { checks: { name: string; status: string; detail: string }[]; summary: { pass: number; warn: number; fail: number } };
    };
    expect(payload.ok).toBe(true);
    expect(payload.command).toBe('doctor');
    expect(Array.isArray(payload.data.checks)).toBe(true);
    expect(payload.data.checks.length).toBeGreaterThanOrEqual(8);
    const counts = { pass: 0, warn: 0, fail: 0 };
    for (const check of payload.data.checks) {
      expect(['PASS', 'WARN', 'FAIL']).toContain(check.status);
      expect(typeof check.name).toBe('string');
      expect(typeof check.detail).toBe('string');
      if (check.status === 'PASS') counts.pass += 1;
      else if (check.status === 'WARN') counts.warn += 1;
      else counts.fail += 1;
    }
    expect(payload.data.summary).toEqual(counts);
  });

  it('keeps the same failing report under --dry-run', () => {
    writeConfig('{ bad');
    const plain = run(['doctor']);
    const dry = run(['--dry-run', 'doctor']);
    expect(plain.status).toBe(1);
    expect(dry.status).toBe(1);
    expect(dry.stdout).toContain('[FAIL] config:');
  });
});
