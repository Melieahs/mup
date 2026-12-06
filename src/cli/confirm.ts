/**
 * Confirmation prompt. -y/--json skip the prompt; otherwise one line is read
 * from stdin. Enter takes the default answer: install defaults to yes ([Y/n]),
 * destructive commands (remove/purge) keep the safe default no ([y/N]).
 * EOF (A47: stdin closed) is always "no" so the caller can abort with
 * CANCELLED (5) without touching the disk.
 */

import fs from 'node:fs';

export type ReadLine = () => string | null;

function readLineFromStdin(): string | null {
  const buffer = Buffer.alloc(1);
  const chunks: string[] = [];
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let read = 0;
    try {
      read = fs.readSync(0, buffer, 0, 1, null);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EAGAIN' || code === 'EWOULDBLOCK') continue;
      return null;
    }
    if (read === 0) return chunks.length > 0 ? chunks.join('') : null;
    const char = buffer.toString('utf8');
    if (char === '\n') return chunks.join('');
    if (char !== '\r') chunks.push(char);
  }
  return null;
}

export interface ConfirmOptions {
  yes: boolean;
  json: boolean;
  /** prompt text, written to stderr */
  question: string;
  /** Answer when the user just presses Enter. Defaults to false (safe). */
  defaultYes?: boolean;
}

/** Returns true when the action may proceed; false means abort (exit 5). */
export function confirmAction(options: ConfirmOptions, readLine: ReadLine = readLineFromStdin): boolean {
  if (options.yes || options.json) return true;
  process.stderr.write(options.question + (options.defaultYes === true ? ' [Y/n] ' : ' [y/N] '));
  const answer = readLine();
  if (answer === null) return false;
  const trimmed = answer.trim();
  if (trimmed === '') return options.defaultYes === true;
  return /^y(es)?$/i.test(trimmed);
}
