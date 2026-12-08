import { describe, expect, it } from 'vitest';
import { archKindOf, formatOf, isExcludedAsset, selectAsset } from '../../src/generator/assets.js';
import type { ReleaseAsset } from '../../src/generator/types.js';

function asset(name: string, size = 100): ReleaseAsset {
  return { name, size, browser_download_url: 'https://example.com/' + name };
}

function codeOf(fn: () => unknown): number {
  try {
    fn();
  } catch (err) {
    return (err as { code?: number }).code ?? 0;
  }
  throw new Error('expected an error');
}

describe('asset naming', () => {
  it('detects every supported artifact format', () => {
    expect(formatOf('Foo.dmg')).toBe('dmg');
    expect(formatOf('Foo.ZIP')).toBe('zip');
    expect(formatOf('Foo.tar.gz')).toBe('tar');
    expect(formatOf('Foo.tgz')).toBe('tar');
    expect(formatOf('Foo.tar')).toBe('tar');
    expect(formatOf('Foo.pkg')).toBe('pkg');
    expect(formatOf('Foo.iso')).toBe('iso');
    expect(formatOf('Foo.exe')).toBeNull();
  });

  it('classifies architecture markers from asset names', () => {
    expect(archKindOf('Foo-universal.dmg')).toBe('universal');
    expect(archKindOf('Foo-universal2.zip')).toBe('universal');
    expect(archKindOf('Foo-arm64.dmg')).toBe('arm64');
    expect(archKindOf('Foo-aarch64.zip')).toBe('arm64');
    expect(archKindOf('Foo-apple-silicon.zip')).toBe('arm64');
    expect(archKindOf('Foo-x86_64.dmg')).toBe('x86_64');
    expect(archKindOf('Foo-intel.dmg')).toBe('x86_64');
    expect(archKindOf('Foo-amd64.zip')).toBe('x86_64');
    expect(archKindOf('Foo.dmg')).toBe('unknown');
    expect(archKindOf('Foo-apple-x86_64.dmg')).toBe('x86_64');
  });

  it('excludes foreign platform and checksum assets', () => {
    expect(isExcludedAsset('Foo-windows-x64.zip')).toBe(true);
    expect(isExcludedAsset('Foo-win-64.zip')).toBe(true);
    expect(isExcludedAsset('Foo-linux-x86_64.tar.gz')).toBe(true);
    expect(isExcludedAsset('Foo-arm64.deb')).toBe(true);
    expect(isExcludedAsset('SHA256SUMS.txt')).toBe(true);
    expect(isExcludedAsset('Foo-arm64.dmg')).toBe(false);
  });
});

describe('selectAsset', () => {
  it('prefers universal, then dmg, then shorter names', () => {
    const chosen = selectAsset([
      asset('Foo-arm64.dmg'),
      asset('Foo-universal.zip'),
      asset('Foo-universal.dmg'),
    ], { arch: 'arm64' });
    expect(chosen.asset.name).toBe('Foo-universal.dmg');
    expect(chosen.arch).toBe('universal');
  });

  it('picks the native architecture and skips the foreign one', () => {
    const chosen = selectAsset([
      asset('Foo-arm64.dmg'),
      asset('Foo-x86_64.dmg'),
    ], { arch: 'x86_64' });
    expect(chosen.asset.name).toBe('Foo-x86_64.dmg');
    expect(chosen.arch).toBe('x86_64');
  });

  it('uses an explicit --asset regular expression', () => {
    const chosen = selectAsset([
      asset('Foo-1.0.0.zip'),
      asset('Foo-1.0.0-arm64.dmg'),
    ], { arch: 'arm64', pattern: 'zip$' });
    expect(chosen.asset.name).toBe('Foo-1.0.0.zip');
  });

  it('falls back to pkg only when no dmg/zip/tar candidate exists', () => {
    expect(selectAsset([asset('Foo.pkg')], { arch: 'arm64' }).format).toBe('pkg');
    expect(selectAsset([asset('Foo.pkg'), asset('Foo.zip')], { arch: 'arm64' }).format).toBe('zip');
  });

  it('reports NOT_FOUND when nothing is eligible', () => {
    expect(codeOf(() => selectAsset([asset('Foo-arm64.dmg')], { arch: 'universal' }))).toBe(3);
    expect(codeOf(() => selectAsset([asset('Foo.txt')], { arch: 'arm64' }))).toBe(3);
    expect(codeOf(() => selectAsset([asset('Foo.zip')], { arch: 'arm64', pattern: 'dmg$' }))).toBe(3);
  });
});
