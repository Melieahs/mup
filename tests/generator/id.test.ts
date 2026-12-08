import { describe, expect, it } from 'vitest';
import { appId, githubId, normalizeId } from '../../src/generator/id.js';

describe('normalizeId', () => {
  it('matches the specification examples', () => {
    expect(normalizeId('alacritty-alacritty')).toBe('alacritty-alacritty');
    expect(normalizeId('Melieahs-Mup.Gen')).toBe('melieahs-mup.gen');
    expect(normalizeId('owner-my_repo')).toBe('owner-my_repo');
    expect(normalizeId('_owner-foo')).toBe('p-_owner-foo');
    expect(normalizeId('.hidden-x')).toBe('hidden-x');
    expect(normalizeId('a---b-c')).toBe('a-b-c');
  });

  it('derives github and app ids', () => {
    expect(githubId('alacritty')).toBe('alacritty');
    expect(githubId('Mup.Gen')).toBe('mup.gen');
    expect(githubId('Visual-Studio-Code')).toBe('visual-studio-code');
    expect(appId('/Applications/Demo App.app')).toBe('demo-app');
  });

  it('truncates long ids deterministically to the schema limit', () => {
    const first = normalizeId('x'.repeat(100));
    const second = normalizeId('x'.repeat(100));
    expect(first).toBe(second);
    expect(first.length).toBe(64);
    expect(first).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
    expect(first.slice(55)).toMatch(/^-[a-f0-9]{8}$/);
  });
});
