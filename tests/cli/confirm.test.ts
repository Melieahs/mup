import { describe, expect, it } from 'vitest';
import { confirmAction } from '../../src/cli/confirm.js';

const answer = (value: string | null) => () => value;

function run(value: string | null, extra: Partial<{ defaultYes: boolean; yes: boolean; json: boolean }> = {}) {
  return confirmAction(
    { yes: false, json: false, question: 'proceed?', ...extra },
    answer(value),
  );
}

describe('confirmAction', () => {
  it('install-style prompt accepts Enter as yes', () => {
    expect(run('', { defaultYes: true })).toBe(true);
  });

  it('install-style prompt accepts y and rejects n', () => {
    expect(run('y', { defaultYes: true })).toBe(true);
    expect(run('yes', { defaultYes: true })).toBe(true);
    expect(run('n', { defaultYes: true })).toBe(false);
  });

  it('remove-style prompt requires an explicit y', () => {
    expect(run('')).toBe(false);
    expect(run('y')).toBe(true);
    expect(run('Y')).toBe(true);
  });

  it('EOF aborts even with a yes default', () => {
    expect(run(null, { defaultYes: true })).toBe(false);
  });

  it('-y and --json skip the prompt', () => {
    expect(run(null, { yes: true })).toBe(true);
    expect(run(null, { json: true })).toBe(true);
  });
});
