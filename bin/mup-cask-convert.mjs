#!/usr/bin/env node
// Zero-dependency launcher for the build-time mup-cask-convert tool.
// Requires `npm run build` (dist/converter/cli.js) first.
import { main } from '../dist/converter/cli.js';

process.exitCode = await main(process.argv.slice(2));
