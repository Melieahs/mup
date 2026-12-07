/**
 * Package id rules shared by the manifest schema, native source indexes and the
 * archive name. An id becomes a file name (manifests/<id>.json, cache/<id>-<v>), a cache
 * prefix and a state key, so "/" and ".." must never reach path.join: an
 * untrusted index or index entry must not be able to escape its directory.
 */

import { EXIT, MupError } from './errors.js';

/** Same expression as manifest.schema.json / repo/source-index.ts. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

/** Throw RUNTIME for an id that could escape its directory or confuse the shell. */
export function assertValidId(value: unknown, context: string): asserts value is string {
  if (isValidId(value)) return;
  throw new MupError(EXIT.RUNTIME, 'invalid package id in ' + context + ': ' + JSON.stringify(value), {
    reason: 'package ids must match ' + ID_PATTERN.source + '; "/", "\\" and ".." are rejected so an id can never escape its directory',
  });
}
