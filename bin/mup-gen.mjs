#!/usr/bin/env node
import { main } from '../dist/generator/cli.js';

try {
  process.exitCode = await main();
} catch (err) {
  process.stderr.write('mup-gen: ' + (err instanceof Error ? err.message : String(err)) + '\n');
  process.exitCode = 1;
}
