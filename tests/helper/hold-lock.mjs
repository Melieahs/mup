#!/usr/bin/env node
/**
 * Test helper: acquire the mup state lock and hold it until killed.
 * Usage: node tests/helper/hold-lock.mjs <mup-root> [command]
 * Prints "ready" on stdout once the lock is held.
 */
import { acquireLock } from '../../dist/core/lock.js';

const root = process.argv[2];
const command = process.argv[3] ?? 'install';
const handle = acquireLock(command, root);
process.stdout.write('ready\n');

process.on('SIGTERM', () => {
  handle.release();
  process.exit(0);
});

// Keep the event loop alive until the parent kills us.
process.stdin.resume();
