import { execFile as execFileCb } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFileCb);
const SCRIPT = fileURLToPath(new URL('../../scripts/merge-manual.mjs', import.meta.url));
const DIST_OK = existsSync(fileURLToPath(new URL('../../dist/core/index.js', import.meta.url)));

const VALID_BASE = {
  schemaVersion: 1,
  id: 'arch-app',
  name: 'Arch App',
  version: '1.0.0',
};

function artifact() {
  return {
    type: 'app',
    format: 'zip',
    url: 'https://example.com/arch-app.zip',
    sha256: 'a'.repeat(64),
    bundleName: 'ArchApp.app',
    install: { scope: 'user', dir: '~/Applications', target: 'ArchApp.app' },
  };
}

async function runMerge(manifest, extraArgs = []) {
  const root = mkdtempSync(path.join(tmpdir(), 'merge-manual-install-'));
  const source = path.join(root, 'source');
  const manual = path.join(root, 'manual');
  mkdirSync(path.join(source, 'manifests'), { recursive: true });
  mkdirSync(path.join(manual, 'manifests'), { recursive: true });
  writeFileSync(path.join(source, 'index.json'), JSON.stringify({ schemaVersion: 1, packages: [] }, null, 2) + '\n');
  writeFileSync(path.join(manual, 'manifests', 'arch-app.json'), JSON.stringify(manifest, null, 2) + '\n');
  const report = path.join(root, 'report.json');
  let code = 0;
  let out = '';
  try {
    const res = await execFileAsync('node', [SCRIPT, '--source', source, '--manual', manual, '--report', report, ...extraArgs]);
    out = res.stdout;
  } catch (err) {
    code = typeof err.code === 'number' ? err.code : -1;
    out = (err.stdout ?? '') + (err.stderr ?? '');
  }
  return { code, out, report: existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')) : null, source };
}

describe.skipIf(!DIST_OK)('merge-manual install-phase validation', () => {
  it('blocks on V11 arch mismatch and exits 2', async () => {
    const manifest = { ...VALID_BASE, os: { arch: ['arm64'] }, artifacts: [artifact()] };
    const res = await runMerge(manifest);
    expect(res.code).toBe(2);
    expect(res.out).toContain('skipped=1');
    expect(res.report?.skipped[0]?.reason).toContain('V11');
    expect(res.report?.merged).toEqual([]);
    expect(existsSync(path.join(res.source, 'manifests', 'arch-app.json'))).toBe(false);
  });

  it('merges with --arch arm64 and warns on V12 without blocking', async () => {
    const manifest = { ...VALID_BASE, os: { min: '99.0', arch: ['arm64'] }, artifacts: [artifact()] };
    const res = await runMerge(manifest, ['--arch', 'arm64']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('merged=1');
    expect(res.out).toContain('warnings=1');
    expect(res.report?.merged.map((m) => m.id)).toEqual(['arch-app']);
    expect(res.report?.warnings[0]?.reason).toContain('V12: os.min 99.0 is newer than host macOS 26');
    expect(res.report?.skipped).toEqual([]);
    expect(existsSync(path.join(res.source, 'manifests', 'arch-app.json'))).toBe(true);
  });

  it('defaults to --arch x86_64 and --macos 26', async () => {
    const matching = { ...VALID_BASE, os: { arch: ['x86_64'] }, artifacts: [artifact()] };
    const ok = await runMerge(matching);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('warnings=0');
    const staleMin = { ...VALID_BASE, os: { min: '27.0', arch: ['x86_64'] }, artifacts: [artifact()] };
    const warn = await runMerge(staleMin);
    expect(warn.code).toBe(0);
    expect(warn.report?.warnings[0]?.reason).toContain('V12: os.min 27.0 is newer than host macOS 26');
    const newerHost = await runMerge(staleMin, ['--macos', '27']);
    expect(newerHost.code).toBe(0);
    expect(newerHost.report?.warnings).toEqual([]);
  });
});