import { describe, expect, it } from 'vitest';
import { signatureIdentityChanged } from '../../src/platform/bundle.js';

function signature(teamId?: string) {
  return { codesign: 'pass' as const, spctl: 'pass' as const, checkedAt: '2026-01-01T00:00:00.000Z', ...(teamId === undefined ? {} : { teamId }) };
}

describe('signatureIdentityChanged', () => {
  it('blocks a real Team ID change', () => {
    expect(signatureIdentityChanged(signature('AAA111'), signature('BBB222'))).toBe(true);
  });

  it('accepts the same Team ID', () => {
    expect(signatureIdentityChanged(signature('AAA111'), signature('AAA111'))).toBe(false);
  });

  it('never blocks when either side has no Team ID', () => {
    expect(signatureIdentityChanged(undefined, signature('AAA111'))).toBe(false);
    expect(signatureIdentityChanged(signature('AAA111'), signature())).toBe(false);
    expect(signatureIdentityChanged(undefined, undefined)).toBe(false);
  });
});
