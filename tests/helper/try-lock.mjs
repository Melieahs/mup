#!/usr/bin/env node
/**
 * Test helper: attempt to acquire the mup state lock and exit with the mup
 * exit code (6 when another process holds it).
 * Usage: node tests/helper/try-lock.mjs <mup-root> [command]
 */
import { acquireLock } from '../../dist/core/lock.js';

const root = process.argv[2];
const command = process.argv[3] ?? 'remove';

try {
  const handle = acquireLock(command, root);
  handle.release();
  process.stdout.write('acquired\n');
  process.exit(0);
} catch (err) {
  process.stderr.write(String(err && err.message ? err.message : err) + '\n');
  process.exit(typeof err?.code === 'number' ? err.code : 1);
}
