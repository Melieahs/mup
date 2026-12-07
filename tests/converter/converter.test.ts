/**
 * mup-cask-convert regression suite (docs/cask-conversion.md section 9).
 *
 * Covers the seven documented samples plus the pkg-only sample, variation
 * selection walkthroughs, id normalization, index generation and the CLI.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadManifest } from '../../src/core/manifest.js';
import { buildIndex, convertCasks, readInput, writeOutputs } from '../../src/converter/index.js';
import { inferDownloadFormat } from '../../src/converter/map.js';
import type { CaskObject, ConversionResult, ConvertedPackage, ConvertOptions } from '../../src/converter/types.js';
import { parseMacosTarget, selectVariant } from '../../src/converter/variants.js';

const CASK_DIR = path.resolve('tests/fixtures/casks');
const BIN = path.resolve('bin/mup-cask-convert.mjs');
const FORMAT_HINTS_FILE = path.resolve('tests/converter/fixtures/cask-format-overrides.json');
const FORMAT_HINTS: Record<string, string> = JSON.parse(readFileSync(FORMAT_HINTS_FILE, 'utf8'));
const HOME = '/tmp/mup-conv-home';
const NOW = '2026-12-06T15:00:00Z';

function options(overrides: Partial<ConvertOptions> = {}): ConvertOptions {
  return { arch: 'x86_64', macos: 26, now: NOW, home: HOME, formatHints: FORMAT_HINTS, ...overrides };
}

let work: string;

beforeEach(() => {
  work = mkdtempSync(path.join(os.tmpdir(), 'mup-conv-'));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

function allCasks(): CaskObject[] {
  return readInput(CASK_DIR).casks;
}

function convertAll(overrides: Partial<ConvertOptions> = {}): ConversionResult {
  return convertCasks(allCasks(), options(overrides));
}

function convertOne(token: string, overrides: Partial<ConvertOptions> = {}): ConvertedPackage {
  const casks = readInput(path.join(CASK_DIR, token + '.json')).casks;
  const result = convertCasks(casks, options(overrides));
  const entry = result.packages[0];
  if (!entry) throw new Error('missing conversion result for ' + token);
  return entry;
}

function findPackage(result: ConversionResult, id: string): ConvertedPackage {
  const entry = result.packages.find((candidate) => candidate.id === id);
  if (!entry) throw new Error('missing package ' + id);
  return entry;
}

/** Write the manifest and validate it with the real core loader (V1-V12). */
function validateWithCore(entry: ConvertedPackage): void {
  if (!entry.manifest) throw new Error('package ' + entry.id + ' has no manifest');
  const dir = path.join(work, 'manifests');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, entry.manifest.id + '.json');
  writeFileSync(file, JSON.stringify(entry.manifest, null, 2) + '\n', 'utf8');
  expect(() => loadManifest(file, { home: HOME })).not.toThrow();
}

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
  return {
    status: result.status ?? -1,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  };
}

function asManifest(entry: ConvertedPackage) {
  if (!entry.manifest) throw new Error('missing manifest for ' + entry.id);
  return entry.manifest;
}

describe('seven sample fixtures (docs 9)', () => {
  it('converts every sample and the pkg sample, and all manifests pass core V1-V12', () => {
    const result = convertAll();
    expect(result.packages).toHaveLength(8);
    const ok = result.packages.filter((entry) => entry.status === 'ok');
    expect(ok.map((entry) => entry.id).sort()).toEqual([
      '1password',
      'firefox',
      'ghostty',
      'google-chrome',
      'iterm2',
      'visual-studio-code',
      'vlc',
    ]);
    for (const entry of ok) validateWithCore(entry);
    const pkg = findPackage(result, 'installer-pkg-sample');
    expect(pkg.status).toBe('skipped');
    expect(pkg.reason).toBe('no-app-artifact');
    expect(pkg.manifest).toBeUndefined();
    expect(pkg.unsupported).toContain('artifact:pkg');
  });

  it('maps firefox (app + uninstall + language variations + zap filtering)', () => {
    const firefox = convertOne('firefox');
    expect(firefox.status).toBe('ok');
    expect(firefox.id).toBe('firefox');
    expect(firefox.version).toBe('161.0.1');
    expect(firefox.format).toBe('dmg');
    expect(firefox.variant).toBe('base');
    const manifest = asManifest(firefox);
    expect(manifest.artifacts[0].format).toBe('dmg');
    expect(manifest.artifacts[0].url).toContain('Firefox%20161.0.1.dmg');
    expect(manifest.artifacts[0].sha256?.startsWith('ca0d765e')).toBe(true);
    expect(manifest.artifacts[0].bundleName).toBe('Firefox.app');
    expect(manifest.artifacts[0].bundleId).toBe('org.mozilla.firefox');
    expect(manifest.artifacts[0].install).toEqual({
      scope: 'user',
      dir: '~/Applications',
      target: 'Firefox.app',
    });
    expect(manifest.uninstall?.bundleIds).toEqual(['org.mozilla.firefox']);
    expect(manifest.purge?.trash).toBe(true);
    expect(manifest.purge?.paths).toContain('~/Library/Caches/org.mozilla.firefox');
    expect(manifest.purge?.paths).not.toContain('/Library/Logs/DiagnosticReports/firefox_*');
    expect(firefox.unsupported).toContain('artifact:command_wrapper');
    expect(firefox.unsupported).toContain('artifact:manpage');
    expect(firefox.unsupported).toContain('zap:unsafe-path');
    expect(firefox.unsupported).toContain('language');
    expect(manifest.notes).toContain('bundle_version: 16126.11.18');
    expect(manifest.notes).toContain('language: en-US');
  });

  it('maps vlc with the tahoe intel64 variation for x86_64 and arm64 base otherwise', () => {
    const x64 = convertOne('vlc');
    expect(x64.status).toBe('ok');
    expect(x64.version).toBe('3.0.24');
    expect(x64.format).toBe('dmg');
    expect(x64.variant).toBe('tahoe');
    const x64Manifest = asManifest(x64);
    expect(x64Manifest.artifacts[0].format).toBe('dmg');
    expect(x64Manifest.artifacts[0].url).toContain('intel64');
    expect(x64Manifest.artifacts[0].sha256?.startsWith('1ef6c903')).toBe(true);
    expect(x64Manifest.artifacts[0].arch).toEqual(['x86_64']);
    expect(x64.unsupported).toContain('artifact:command_wrapper');

    const arm = convertOne('vlc', { arch: 'arm64' });
    expect(arm.status).toBe('ok');
    expect(arm.variant).toBe('base');
    expect(asManifest(arm).artifacts[0].url).toContain('arm64.dmg');
    expect(asManifest(arm).artifacts[0].arch).toEqual(['arm64']);

    const old = convertOne('vlc', { macos: 10 });
    expect(old.status).toBe('skipped');
    expect(old.reason).toBe('arch-mismatch');
  });

  it('maps 1password with cross-architecture variations', () => {
    const x64 = convertOne('1password');
    expect(x64.status).toBe('ok');
    expect(x64.version).toBe('8.12.48');
    expect(x64.format).toBe('zip');
    expect(x64.variant).toBe('tahoe');
    const x64Manifest = asManifest(x64);
    expect(x64Manifest.artifacts[0].url).toContain('x86_64.zip');
    expect(x64Manifest.artifacts[0].sha256?.startsWith('7f20b2ac')).toBe(true);
    expect(x64.unsupported).toContain('uninstall:launchctl');

    const arm = convertOne('1password', { arch: 'arm64' });
    expect(arm.status).toBe('ok');
    expect(arm.variant).toBe('base');
    expect(asManifest(arm).artifacts[0].url).toContain('aarch64.zip');

    const old = convertOne('1password', { macos: 11 });
    expect(old.status).toBe('skipped');
    expect(old.reason).toBe('arch-mismatch');
  });

  it('maps visual-studio-code variations and the arm64 fallback', () => {
    const x64 = convertOne('visual-studio-code');
    expect(x64.status).toBe('ok');
    expect(x64.version).toBe('1.149.0');
    expect(x64.variant).toBe('tahoe');
    expect(x64.format).toBe('zip');
    expect(asManifest(x64).artifacts[0].url).toContain('1.149.0/darwin/stable');
    expect(x64.unsupported).toContain('artifact:binary');

    const arm11 = convertOne('visual-studio-code', { arch: 'arm64', macos: 11 });
    expect(arm11.status).toBe('ok');
    expect(arm11.version).toBe('1.106.3');
    expect(asManifest(arm11).artifacts[0].url).toContain('darwin-arm64');

    const arm26 = convertOne('visual-studio-code', { arch: 'arm64', macos: 26 });
    expect(arm26.status).toBe('ok');
    expect(arm26.version).toBe('1.106.3');
    expect(asManifest(arm26).artifacts[0].url).toContain('darwin-arm64');
  });

  it('fails an extension-less download when no format hint exists', () => {
    const entry = convertOne('visual-studio-code', { formatHints: undefined });
    expect(entry.status).toBe('failed');
    expect(entry.reason).toContain('unknown-format');
    expect(entry.manifest).toBeUndefined();
  });

  it('maps iterm2 (zip) and ghostty (manpage/completion unsupported)', () => {
    const iterm = convertOne('iterm2');
    expect(iterm.status).toBe('ok');
    expect(iterm.format).toBe('zip');
    expect(iterm.variant).toBe('base');
    expect(asManifest(iterm).artifacts[0].format).toBe('zip');
    expect(asManifest(iterm).artifacts[0].url).toContain('iTerm2-3_7_9.zip');
    expect(asManifest(iterm).artifacts[0].sha256?.startsWith('beb96a10')).toBe(true);
    expect(iterm.unsupported).toEqual([]);

    const ghostty = convertOne('ghostty');
    expect(ghostty.status).toBe('ok');
    expect(ghostty.format).toBe('dmg');
    expect(asManifest(ghostty).artifacts[0].format).toBe('dmg');
    expect(asManifest(ghostty).artifacts[0].url).toContain('Ghostty.dmg');
    expect(asManifest(ghostty).artifacts[0].sha256?.startsWith('3a02075d')).toBe(true);
    expect(ghostty.unsupported).toContain('artifact:manpage');
    expect(ghostty.unsupported).toContain('artifact:zsh_completion');
    expect(ghostty.unsupported).toContain('artifact:bash_completion');
    expect(ghostty.unsupported).toContain('artifact:fish_completion');
  });

  it('maps google-chrome with no_check and a zap launchctl entry', () => {
    const chrome = convertOne('google-chrome');
    expect(chrome.status).toBe('ok');
    expect(chrome.version).toBe('158.0.8127.108');
    expect(chrome.format).toBe('dmg');
    const manifest = asManifest(chrome);
    expect(manifest.artifacts[0].url).toContain('googlechrome.dmg');
    expect(manifest.artifacts[0].sha256).toBeUndefined();
    expect(manifest.notes).toBeDefined();
    expect(manifest.notes).toContain('no_check');
    // Wildcards are not part of the P0 purge contract (V9 rejects them), so the
    // converter drops them and reports why instead of emitting an invalid path.
    expect(manifest.purge?.paths).not.toContain('/Library/Caches/com.google.SoftwareUpdate.*');
    expect(manifest.purge?.paths).toContain('~/Library/Caches/com.google.Chrome');
    expect(chrome.unsupported).toContain('zap:wildcard');
    expect(chrome.unsupported).toContain('zap:launchctl');
  });
});

describe('pkg-only casks', () => {
  it('records artifact:pkg and writes no installable package', () => {
    const pkg = convertOne('installer-pkg-sample');
    expect(pkg.status).toBe('skipped');
    expect(pkg.reason).toBe('no-app-artifact');
    expect(pkg.manifest).toBeUndefined();
    expect(pkg.unsupported).toContain('artifact:pkg');
    const out = path.join(work, 'out');
    const result = convertCasks(readInput(path.join(CASK_DIR, 'installer-pkg-sample.json')).casks, options());
    writeOutputs(result, { outDir: out, index: true, check: false });
    expect(existsSync(path.join(out, 'manifests', 'installer-pkg-sample.json'))).toBe(false);
    const index = JSON.parse(readFileSync(path.join(out, 'index.json'), 'utf8'));
    expect(index.packages).toEqual([]);
  });
});

describe('id normalization (docs 3.3)', () => {
  function caskWith(token: string, extra: Record<string, unknown> = {}): CaskObject {
    return {
      token,
      name: [token],
      version: '1.0.0',
      url: 'https://example.com/' + token.replace(/[^a-z0-9]/g, '-') + '.dmg',
      sha256: 'a'.repeat(64),
      artifacts: [{ app: [token + '.app'] }],
      ...extra,
    };
  }

  it('sanitizes + tokens deterministically', () => {
    const result = convertCasks([caskWith('iina+'), caskWith('xournal++')], options());
    expect(result.packages.map((entry) => entry.id).sort()).toEqual(['iina-plus', 'xournal-plus']);
    for (const entry of result.packages) {
      expect(entry.status).toBe('ok');
      expect(entry.manifest?.upstream?.ref).toBe(entry.token);
    }
  });

  it('keeps the plain token and skips a @version token sharing its base id', () => {
    const result = convertCasks([caskWith('node@22'), caskWith('node')], options());
    const plain = result.packages.find((entry) => entry.token === 'node');
    expect(plain?.status).toBe('ok');
    expect(plain?.id).toBe('node');
    const versioned = result.packages.find((entry) => entry.token === 'node@22');
    expect(versioned?.status).toBe('skipped');
    expect(versioned?.reason).toBe('duplicate-base-id');
  });

  it('uses the base id when only @version tokens exist, recording the original token', () => {
    const result = convertCasks([caskWith('1password@7', { name: ['1Password 7'] })], options());
    const entry = result.packages[0];
    expect(entry.status).toBe('ok');
    expect(entry.id).toBe('1password');
    expect(entry.manifest?.notes).toContain('token: 1password@7');
  });
});

describe('multi-app artifacts (docs 4.6)', () => {
  function multiApp(artifacts: unknown[]): CaskObject {
    return {
      token: 'multi-app',
      name: ['Multi App'],
      version: '1.0.0',
      url: 'https://example.com/multi.dmg',
      sha256: 'b'.repeat(64),
      artifacts,
    };
  }

  it('installs the first app and records the others as unsupported', () => {
    const result = convertCasks([multiApp([{ app: ['Main.app'] }, { app: ['Helper.app'] }])], options());
    const entry = result.packages[0];
    expect(entry.status).toBe('ok');
    expect(entry.manifest?.artifacts[0].bundleName).toBe('Main.app');
    expect(entry.unsupported).toContain('artifact:app');
  });

  it('skips a cask that ships three or more apps as a suite', () => {
    const result = convertCasks(
      [multiApp([{ app: ['A.app'] }, { app: ['B.app'] }, { app: ['C.app'] }])],
      options(),
    );
    expect(result.packages[0].status).toBe('skipped');
    expect(result.packages[0].reason).toBe('multi-app-suite');
  });
});

describe('variation selection helpers', () => {
  it('parses code names and rejects patch versions', () => {
    expect(parseMacosTarget('tahoe')).toEqual({ ok: true, major: 26, canonical: '26' });
    expect(parseMacosTarget('15')).toEqual({ ok: true, major: 15, canonical: '15' });
    expect(parseMacosTarget('15.3').ok).toBe(false);
    expect(parseMacosTarget('mystery').ok).toBe(false);
  });

  it('selects exact, then highest-le, then base', () => {
    const variations = {
      big_sur: { url: 'https://x/1.dmg' },
      monterey: { url: 'https://x/2.dmg' },
      arm64_big_sur: { url: 'https://x/3.dmg' },
      x86_64_linux: { url: 'https://x/linux.dmg' },
      future_name: { url: 'https://x/f.dmg' },
    };
    expect(selectVariant(variations, 'x86_64', 12).key).toBe('monterey');
    expect(selectVariant(variations, 'x86_64', 14).key).toBe('monterey');
    expect(selectVariant(variations, 'arm64', 14).key).toBe('arm64_big_sur');
    expect(selectVariant({}, 'x86_64', 26).key).toBeNull();
  });

  it('infers download format from the URL suffix', () => {
    expect(inferDownloadFormat('https://x/a.dmg')).toBe('dmg');
    expect(inferDownloadFormat('https://x/a.zip?download=1')).toBe('zip');
    expect(inferDownloadFormat('https://x/a.pkg')).toBe('pkg');
    expect(inferDownloadFormat('https://update.code.visualstudio.com/latest/darwin/stable')).toBeNull();
  });
});

describe('index.json (native source format)', () => {
  it('writes schemaVersion 1 with sorted packages and download extensions', () => {
    const result = convertAll();
    const index = buildIndex(result);
    expect(index.schemaVersion).toBe(1);
    expect(Array.isArray(index.packages)).toBe(true);
    expect(index.packages).toHaveLength(7);
    const ids = index.packages.map((entry) => entry.id);
    expect(ids).toEqual([...ids].sort());
    for (const entry of index.packages) {
      expect(entry.manifest).toBe('manifests/' + entry.id + '.json');
      expect(typeof entry.name).toBe('string');
      expect(typeof entry.version).toBe('string');
    }
    const firefox = index.packages.find((entry) => entry.id === 'firefox');
    expect(firefox?.download).toEqual({ format: 'dmg' });
    expect(index.packages.some((entry) => entry.id === 'installer-pkg-sample')).toBe(false);
  });
});

describe('CLI', () => {
  it('shows help and version without an input', () => {
    const help = runCli(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Usage: mup-cask-convert');
    expect(help.stdout).toContain('--input');
    expect(help.stdout).toContain('--report');
    const version = runCli(['--version']);
    expect(version.status).toBe(0);
    expect(version.stdout).toContain('mup-cask-convert 1.0.0');
  });

  it('converts a single fixture end to end with --index and --report', () => {
    const out = path.join(work, 'cli-out');
    const report = path.join(work, 'custom-report.json');
    const result = runCli([
      '--input', path.join(CASK_DIR, 'vlc.json'),
      '--output', out,
      '--arch', 'x86_64',
      '--macos', '26',
      '--index',
      '--report', report,
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('1 ok');
    const manifestFile = path.join(out, 'manifests', 'vlc.json');
    expect(existsSync(manifestFile)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    expect(manifest.artifacts[0].url).toContain('intel64');
    expect(existsSync(path.join(out, 'index.json'))).toBe(true);
    expect(existsSync(report)).toBe(true);
    const reportJson = JSON.parse(readFileSync(report, 'utf8'));
    expect(reportJson.target).toEqual({ arch: 'x86_64', macos: '26' });
    expect(reportJson.packages[0]).toMatchObject({ token: 'vlc', status: 'ok', variant: 'tahoe' });
  });

  it('uses --format-hints to resolve an extension-less artifact URL', () => {
    const out = path.join(work, 'hinted-out');
    const report = path.join(work, 'hinted-report.json');
    const result = runCli([
      '--input', path.join(CASK_DIR, 'visual-studio-code.json'),
      '--output', out,
      '--arch', 'x86_64',
      '--macos', '26',
      '--report', report,
      '--format-hints', FORMAT_HINTS_FILE,
    ]);
    expect(result.status).toBe(0);
    const reportJson = JSON.parse(readFileSync(report, 'utf8'));
    expect(reportJson.packages[0]).toMatchObject({ token: 'visual-studio-code', status: 'ok', format: 'zip' });
    const manifest = JSON.parse(readFileSync(path.join(out, 'manifests', 'visual-studio-code.json'), 'utf8'));
    expect(manifest.artifacts[0].url).toContain('1.149.0/darwin/stable');
    expect(runCli(['--help']).stdout).toContain('--format-hints');
  });

  it('writes nothing in --check mode', () => {
    const out = path.join(work, 'check-out');
    const result = runCli([
      '--input', CASK_DIR,
      '--output', out,
      '--arch', 'x86_64',
      '--macos', '26',
      '--check',
      '--format-hints', FORMAT_HINTS_FILE,
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Check passed');
    expect(existsSync(out)).toBe(false);
  });

  it('reports partial success in --check mode when a container cannot be inferred', () => {
    const out = path.join(work, 'check-out-nohints');
    const result = runCli([
      '--input', CASK_DIR,
      '--output', out,
      '--arch', 'x86_64',
      '--macos', '26',
      '--check',
    ]);
    expect(result.status).toBe(10);
    expect(existsSync(out)).toBe(false);
  });

  it('rejects usage errors and unreadable input with the documented codes', () => {
    expect(runCli(['--input', path.join(CASK_DIR, 'vlc.json')]).status).toBe(1);
    expect(runCli(['--input', path.join(CASK_DIR, 'vlc.json'), '--output', work, '--arch', 'sparc']).status).toBe(1);
    expect(runCli(['--input', path.join(CASK_DIR, 'vlc.json'), '--output', work, '--macos', '15.3']).status).toBe(1);
    expect(runCli(['--input', path.join(work, 'missing.json'), '--output', work]).status).toBe(2);
    const unknown = runCli(['--input', path.join(CASK_DIR, 'vlc.json'), '--output', work, '--bogus']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('mup-cask-convert:');
  });
});
