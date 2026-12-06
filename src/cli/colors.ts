/**
 * Minimal color gate. P0 never needs ANSI output: decoration would have to be
 * suppressed for non-TTY/--no-color/NO_COLOR anyway (A46), so the helpers just
 * report whether coloring is allowed and leave text unchanged.
 */

export function colorEnabled(noColorFlag: boolean): boolean {
  if (noColorFlag) return false;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') return false;
  if (process.env.TERM === 'dumb') return false;
  return Boolean(process.stdout.isTTY);
}

export function paint(text: string, _color: string, enabled: boolean): string {
  return enabled ? text : text;
}
