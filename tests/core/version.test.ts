import { describe, expect, it } from 'vitest';
import { compareVersions, isNewerVersion, sortByVersionDesc } from '../../src/core/version.js';

describe('compareVersions', () => {
  it('compares the reference cases from the P0 acceptance sheet', () => {
    expect(compareVersions('141.0.3', '142.0')).toBe(-1);
    expect(compareVersions('142.0', '141.0.3')).toBe(1);
    expect(compareVersions('142.0', '142.0.0')).toBe(0);
  });

  it('handles date based versions numerically', () => {
    expect(compareVersions('2024.10.1', '2024.9.1')).toBe(1);
    expect(compareVersions('2024.10.1', '2024.10.1')).toBe(0);
    expect(compareVersions('2024.10.1', '2025.1.0')).toBe(-1);
  });

  it('handles four part upstream build numbers', () => {
    expect(compareVersions('3.0.20.1', '3.0.21')).toBe(-1);
    expect(compareVersions('3.0.21', '3.0.20.1')).toBe(1);
    expect(compareVersions('3.0.20.1', '3.0.20.2')).toBe(-1);
  });

  it('treats missing segments as zero and ignores a leading v', () => {
    expect(compareVersions('1.0', '1')).toBe(0);
    expect(compareVersions('v2.1', '2.0.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0.0')).toBe(0);
  });

  it('falls back to string comparison for non numeric segments', () => {
    expect(compareVersions('1.0.beta', '1.0.alpha')).toBe(1);
    expect(compareVersions('1.0.beta', '1.0.beta')).toBe(0);
  });
});

describe('isNewerVersion', () => {
  it('is strict', () => {
    expect(isNewerVersion('141.0.3', '141.0.3')).toBe(false);
    expect(isNewerVersion('141.0.4', '141.0.3')).toBe(true);
  });
});

describe('sortByVersionDesc', () => {
  it('sorts newest first', () => {
    const sorted = sortByVersionDesc(['1.0.0', '141.0.3', '2.0'], (version) => version);
    expect(sorted).toEqual(['141.0.3', '2.0', '1.0.0']);
  });
});
