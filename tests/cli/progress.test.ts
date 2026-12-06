import { describe, expect, it } from 'vitest';
import {
  createProgressReporter,
  formatBytes,
  formatDuration,
  formatRate,
  REDRAW_MS,
} from '../../src/cli/progress.js';

function fakeStream(): { chunks: string[]; stream: NodeJS.WriteStream } {
  const chunks: string[] = [];
  const stream = {
    write(text: string): boolean {
      chunks.push(text);
      return true;
    },
  } as unknown as NodeJS.WriteStream;
  return { chunks, stream };
}

describe('format helpers', () => {
  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(34_084_491)).toBe('32.5 MB');
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.0 GB');
  });

  it('formats rates and durations', () => {
    expect(formatRate(1_048_576)).toBe('1.0 MB/s');
    expect(formatRate(0)).toBe('0 B/s');
    expect(formatDuration(7.34)).toBe('7.3s');
    expect(formatDuration(-1)).toBe('0.0s');
  });
});

describe('createProgressReporter', () => {
  it('writes nothing when disabled', () => {
    const { chunks, stream } = fakeStream();
    const reporter = createProgressReporter({ id: 'pkg', enabled: false, stream });
    reporter.event({ phase: 'download', received: 10, total: 100 });
    reporter.event({ phase: 'unpack' });
    reporter.finish();
    expect(chunks).toEqual([]);
  });

  it('draws a throttled download line and clears it at verify', () => {
    const { chunks, stream } = fakeStream();
    let clock = 0;
    const reporter = createProgressReporter({
      id: 'pkg',
      enabled: true,
      stream,
      now: () => clock,
    });
    clock = 1000;
    reporter.event({ phase: 'download', received: 10, total: 100 });
    expect(chunks.join('')).toContain('Downloading pkg 10 B / 100 B (10%)');
    expect(chunks[0]?.startsWith('\r\x1b[2K')).toBe(true);

    // within REDRAW_MS: skipped
    const before = chunks.length;
    clock = 1000 + REDRAW_MS - 1;
    reporter.event({ phase: 'download', received: 30, total: 100 });
    expect(chunks.length).toBe(before);

    clock = 1400;
    reporter.event({ phase: 'download', received: 100, total: 100 });
    expect(chunks.join('')).toContain('(100%)');

    clock = 2000;
    reporter.event({ phase: 'verify' });
    const text = chunks.join('');
    expect(text).toContain('Downloaded pkg (100 B in 1.0s)');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('reports stages and finish clears a pending line', () => {
    const { chunks, stream } = fakeStream();
    let clock = 0;
    const reporter = createProgressReporter({ id: 'ghostty', enabled: true, stream, now: () => clock });
    clock = 500;
    reporter.event({ phase: 'download', received: 5, total: 50 });
    reporter.event({ phase: 'unpack' });
    reporter.event({ phase: 'copy' });
    const text = chunks.join('');
    expect(text).toContain('Downloaded ghostty (5 B in 0.0s)');
    expect(text).toContain('Unpacking ghostty...\n');
    expect(text).toContain('Installing ghostty.app...\n');

    const { chunks: chunks2, stream: stream2 } = fakeStream();
    let clock2 = 0;
    const reporter2 = createProgressReporter({ id: 'x', enabled: true, stream: stream2, now: () => clock2 });
    clock2 = 200;
    reporter2.event({ phase: 'download', received: 1, total: 2 });
    reporter2.finish();
    expect(chunks2[chunks2.length - 1]).toBe('\r\x1b[2K');
    const count = chunks2.length;
    reporter2.finish();
    expect(chunks2.length).toBe(count);
  });
});
