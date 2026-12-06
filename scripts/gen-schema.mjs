#!/usr/bin/env node
/**
 * Generate src/core/schema/manifest-schema.generated.ts from schema/manifest.schema.json.
 *
 * Why codegen instead of a runtime JSON import:
 *   - the schema file stays the single source of truth (docs/p0-architecture.md A2);
 *   - dist/ stays a self-contained bundle later (no JSON file to ship alongside mup.js);
 *   - tsc/vitest need no import-attribute or JSON-loader configuration.
 * tests/core/validator.test.ts asserts the generated copy stays in sync with
 * schema/manifest.schema.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const schemaFile = fileURLToPath(new URL('../schema/manifest.schema.json', import.meta.url));
const outFile = fileURLToPath(new URL('../src/core/schema/manifest-schema.generated.ts', import.meta.url));

const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
const body = JSON.stringify(schema, null, 2);

const output = [
  '// AUTO-GENERATED FILE - DO NOT EDIT.',
  '// Source: schema/manifest.schema.json',
  '// Regenerate with: npm run gen:schema',
  '',
  `export const manifestSchema = ${body} as const;`,
  '',
].join('\n');

writeFileSync(outFile, output, 'utf8');
