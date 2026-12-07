#!/usr/bin/env node
/**
 * mup executable entry (package.json bin): delegates to the CLI layer.
 * Kept deliberately tiny; every command lives under src/cli/commands.
 *
 * Deliberately no top-level await: the single-file binary build bundles this
 * entry to CommonJS (Node SEA), where top-level await cannot be expressed. The
 * promise chain keeps `node dist/index.js` behaviour identical: the exit code
 * is applied once main() settles, and an unexpected rejection is reported on
 * stderr with exit code 1.
 */

import { main } from './cli/main.js';

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write('mup: ' + message + '\n');
    process.exitCode = 1;
  },
);
