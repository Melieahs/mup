#!/usr/bin/env node
/**
 * mup executable entry (package.json bin): delegates to the CLI layer.
 * Kept deliberately tiny; every command lives under src/cli/commands.
 */

import { main } from './cli/main.js';

process.exitCode = await main(process.argv.slice(2));
