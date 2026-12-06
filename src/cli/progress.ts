/**
 * Interactive install progress for the CLI: a single self-overwriting line on
 * stderr while an artifact downloads, plus one short line per install stage.
 *
 * The reporter is stderr-only and TTY-only so --json output stays exactly one
 * JSON object, logs stay greppable when piped, and --quiet stays silent.
 * All timing goes through opts.now so tests never depend on wall time.
 */

import type { InstallProgress } from '../platform/install.js';

const UNIT = 1024;
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** Human byte size with one decimal above the byte unit: 34.1 MB. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unit = 0;
  while (value >= UNIT && unit < UNITS.length - 1) {
    value /= UNIT;
    unit += 1;
  }
  return unit === 0 ? String(Math.round(value)) + ' B' : value.toFixed(1) + ' ' + UNITS[unit];
}

/** Download rate: 5.2 MB/s. */
export function formatRate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s';
  return formatBytes(bytesPerSecond) + '/s';
}

/** Elapsed seconds for a finished download: 7.3s. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0.0s';
  return seconds.toFixed(1) + 's';
}

export interface ProgressOptions {
  /** package id shown in the progress line */
  id: string;
  /** false disables all output (non-TTY, --json, --quiet) */
  enabled: boolean;
  stream: NodeJS.WriteStream;
  /** injectable clock for deterministic tests */
  now?: () => number;
}

export interface ProgressReporter {
  /** Feed one install event. */
  event(event: InstallProgress): void;
  /** Clear a pending download line (safe to call twice). */
  finish(): void;
}

/** Minimum gap between two download-line redraws. */
export const REDRAW_MS = 120;

export function createProgressReporter(opts: ProgressOptions): ProgressReporter {
  const now = opts.now ?? (() => Date.now());
  const write = (text: string): void => {
    opts.stream.write(text);
  };
  let startedAt: number | undefined;
  let lastDrawAt = 0;
  let lastReceived = 0;
  let drawing = false;
  let total: number | undefined;

  const clearLine = (): void => {
    if (drawing) {
      write('\r\x1b[2K');
      drawing = false;
    }
  };

  const renderDownload = (received: number): void => {
    const elapsed = startedAt === undefined ? 0 : (now() - startedAt) / 1000;
    const rate = elapsed > 0 ? received / elapsed : 0;
    const progress =
      total !== undefined && total > 0
        ? formatBytes(received) + ' / ' + formatBytes(total) + ' (' + String(Math.min(100, Math.floor((received / total) * 100))) + '%)'
        : formatBytes(received);
    write('\r\x1b[2KDownloading ' + opts.id + ' ' + progress + ' ' + formatRate(rate));
    drawing = true;
    lastDrawAt = now();
    lastReceived = received;
  };

  const finishDownload = (): void => {
    if (startedAt === undefined) return;
    const elapsed = (now() - startedAt) / 1000;
    clearLine();
    write('Downloaded ' + opts.id + ' (' + formatBytes(lastReceived) + ' in ' + formatDuration(elapsed) + ')\n');
    startedAt = undefined;
  };

  if (!opts.enabled) {
    return { event: () => undefined, finish: () => undefined };
  }

  return {
    event(event: InstallProgress): void {
      switch (event.phase) {
        case 'download': {
          if (startedAt === undefined) startedAt = now();
          total = event.total;
          lastReceived = event.received;
          if (now() - lastDrawAt >= REDRAW_MS) renderDownload(event.received);
          return;
        }
        case 'verify': {
          finishDownload();
          return;
        }
        case 'unpack': {
          finishDownload();
          write('Unpacking ' + opts.id + '...\n');
          return;
        }
        case 'copy': {
          finishDownload();
          write('Installing ' + opts.id + '.app...\n');
          return;
        }
        case 'signature': {
          // Fast; the final "1 installed" line reports the result.
          return;
        }
      }
    },
    finish(): void {
      clearLine();
      startedAt = undefined;
    },
  };
}
