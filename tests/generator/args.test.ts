import { describe, expect, it } from 'vitest';
import { parseArgs } from '../../src/generator/args.js';

function codeOf(fn: () => unknown): number {
  try {
    fn();
  } catch (err) {
    return (err as { code?: number }).code ?? 0;
  }
  throw new Error('expected an error');
}

describe('parseArgs', () => {
  it('defaults a bare argument to github mode and parses --flag=value', () => {
    const parsed = parseArgs(['owner/repo', '--tag=v1.2.3', '--arch=arm64', '--no-inspect']);
    expect(parsed.mode).toBe('github');
    expect(parsed.input).toBe('owner/repo');
    expect(parsed.options.tag).toBe('v1.2.3');
    expect(parsed.options.arch).toBe('arm64');
    expect(parsed.options.archExplicit).toBe(true);
    expect(parsed.options.noInspect).toBe(true);
    expect(parsed.options.maxDownloadMb).toBe(500);
  });

  it('supports explicit github/app subcommands and short flags', () => {
    const app = parseArgs(['app', 'Demo.app', '--url', 'https://example.com/Demo.zip', '-q', '-v']);
    expect(app.mode).toBe('app');
    expect(app.input).toBe('Demo.app');
    expect(app.options.quiet).toBe(true);
    expect(app.options.verbose).toBe(true);
    const github = parseArgs(['github', 'owner/repo', '--asset', 'zip$']);
    expect(github.mode).toBe('github');
  });

  it('recognizes help and version modes', () => {
    expect(parseArgs(['help']).mode).toBe('help');
    expect(parseArgs(['version']).mode).toBe('version');
    expect(parseArgs(['--version']).version).toBe(true);
    expect(parseArgs(['--help']).help).toBe(true);
  });

  it('treats everything after -- as positional input', () => {
    const parsed = parseArgs(['--', 'owner/repo']);
    expect(parsed.mode).toBe('github');
    expect(parsed.input).toBe('owner/repo');
  });

  it('rejects unknown options, clustered short flags and missing values with USAGE', () => {
    expect(codeOf(() => parseArgs(['owner/repo', '--bogus']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '-qx']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '--tag']))).toBe(2);
    expect(codeOf(() => parseArgs([]))).toBe(2);
    expect(codeOf(() => parseArgs(['app']))).toBe(2);
  });

  it('enforces mode-specific options and mutual exclusion', () => {
    expect(codeOf(() => parseArgs(['owner/repo', '--url', 'https://x']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '--sha256', 'a'.repeat(64)]))).toBe(2);
    expect(codeOf(() => parseArgs(['app', 'Demo.app', '--url', 'https://x', '--tag', 'v1']))).toBe(2);
    expect(codeOf(() => parseArgs(['app', 'Demo.app', '--url', 'https://x', '--out', 'a', '--submit', 'b']))).toBe(2);
    expect(codeOf(() => parseArgs(['app', 'Demo.app']))).toBe(2);
  });

  it('parses --format and --dry-run only in their valid combinations', () => {
    const parsed = parseArgs(['owner/repo', '--format', 'zip', '--dry-run', '--submit', 'repo']);
    expect(parsed.options.format).toBe('zip');
    expect(parsed.options.dryRun).toBe(true);
    expect(parsed.options.submit).toBe('repo');
    expect(codeOf(() => parseArgs(['owner/repo', '--format', 'rar']))).toBe(2);
    expect(parseArgs(['app', 'Demo.app', '--url', 'https://x/Demo.dmg', '--format', 'zip']).options.format).toBe('zip');
    expect(parseArgs(['app', 'Demo.app', '--url', 'https://x/Demo.iso', '--format', 'iso']).options.format).toBe('iso');
    expect(codeOf(() => parseArgs(['app', 'Demo.app', '--url', 'https://x', '--archive', 'out.zip', '--format', 'dmg']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '--dry-run']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '--dry-run', '--out', 'dir']))).toBe(2);
  });

  it('validates ids, sha256, archive names, arch, timestamps and download caps', () => {
    expect(codeOf(() => parseArgs(['owner/repo', '--id', 'Bad Id']))).toBe(2);
    expect(codeOf(() => parseArgs(['app', 'Demo.app', '--url', 'https://x', '--sha256', 'xyz']))).toBe(2);
    expect(codeOf(() => parseArgs(['app', 'Demo.app', '--url', 'https://x', '--archive', 'out.tar.gz']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '--arch', 'ppc']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '--now', 'yesterday']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '--max-download-mb', '0']))).toBe(2);
    expect(codeOf(() => parseArgs(['owner/repo', '--asset', '[']))).toBe(2);
    expect(codeOf(() => parseArgs(['app', 'Demo.app', '--url', 'https://x', '--bundle-name', 'Demo']))).toBe(2);
  });
});
