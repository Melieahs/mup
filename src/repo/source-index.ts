/**
 * Native source index (index.json) reading for repo add / update.
 *
 * A source is a local directory with index.json plus manifests/<id>.json
 * (requirements section 3.3). Every packages[].manifest must stay inside the
 * source root: the index is untrusted input and must never read arbitrary
 * files through "..". Any structural problem is a RUNTIME (1) error whose
 * message is reused verbatim by `mup repo add` and `mup update`.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RepoIndex, RepoIndexEntry } from '../types.js';
import { EXIT, MupError } from '../core/errors.js';
import { ID_PATTERN } from '../core/id.js';
import { isUnder } from '../core/paths.js';
import { VERSION_PATTERN } from '../core/version.js';

function invalid(sourcePath: string, detail: string): MupError {
  return new MupError(EXIT.RUNTIME, 'invalid repository at ' + sourcePath + ': ' + detail, {
    reason: 'a native source is a directory containing index.json and manifests/<id>.json',
    hint: 'fix the source layout or point --path at a valid native source',
  });
}

/** Resolve a config/--path repo source to an absolute directory (file:// or path). */
export function repoSourcePath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath === '') {
    throw new MupError(EXIT.RUNTIME, 'invalid repository path: empty value');
  }
  if (rawPath.startsWith('file://')) {
    try {
      return fileURLToPath(rawPath);
    } catch {
      throw new MupError(EXIT.RUNTIME, 'invalid repository path: malformed file:// URL: ' + rawPath);
    }
  }
  if (rawPath.includes('://')) {
    throw new MupError(EXIT.RUNTIME, 'invalid repository path: unsupported scheme in ' + rawPath);
  }
  if (!path.isAbsolute(rawPath)) {
    throw new MupError(EXIT.RUNTIME, 'invalid repository path: must be absolute: ' + rawPath);
  }
  return path.resolve(rawPath);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Package id pattern (core/id.ts), identical to manifest.schema.json:
 * lower-case letters, digits, dot, underscore and hyphen. Applied to index
 * entries too because the id becomes a file name (manifests/<id>.json) and a
 * state key: "/", ".." or an absolute path must be rejected here, not silently
 * become a path.
 */
export { ID_PATTERN };

function parseEntry(value: unknown, index: number, sourceRoot: string, sourcePath: string): RepoIndexEntry {
  if (!isObject(value)) throw invalid(sourcePath, 'packages[' + index + '] must be an object');
  const id = value.id;
  const name = value.name;
  const version = value.version;
  const manifest = value.manifest;
  if (typeof id !== 'string' || id === '') throw invalid(sourcePath, 'packages[' + index + '].id must be a non-empty string');
  if (!ID_PATTERN.test(id)) {
    throw invalid(sourcePath, 'packages[' + index + '].id must match ' + ID_PATTERN.source + ': ' + id);
  }
  if (typeof name !== 'string' || name === '') throw invalid(sourcePath, 'packages[' + index + '].name must be a non-empty string');
  if (typeof version !== 'string' || version === '') throw invalid(sourcePath, 'packages[' + index + '].version must be a non-empty string');
  if (!VERSION_PATTERN.test(version)) {
    throw invalid(sourcePath, 'packages[' + index + '].version must match ' + VERSION_PATTERN.source + ': ' + JSON.stringify(version));
  }
  if (typeof manifest !== 'string' || manifest === '') throw invalid(sourcePath, 'packages[' + index + '].manifest must be a non-empty string');
  if (path.isAbsolute(manifest)) throw invalid(sourcePath, 'packages[' + index + '].manifest must be relative to the source root');
  const resolved = path.resolve(sourceRoot, manifest);
  if (!isUnder(sourceRoot, resolved) || resolved === path.resolve(sourceRoot)) {
    throw invalid(sourcePath, 'packages[' + index + '].manifest escapes the source root: ' + manifest);
  }
  return { id, name, version, manifest };
}

/**
 * Read and validate <source>/index.json. Errors carry the source path so both
 * repo add (exit 1) and update (source marked error) can report one line.
 */
export function readSourceIndex(sourcePath: string): RepoIndex {
  const root = repoSourcePath(sourcePath);
  let isDir = false;
  try {
    isDir = statSync(root).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw invalid(sourcePath, 'directory not found');
  const indexFile = path.join(root, 'index.json');
  if (!existsSync(indexFile)) throw invalid(sourcePath, 'index.json not found');
  let text: string;
  try {
    text = readFileSync(indexFile, 'utf8');
  } catch (err) {
    throw invalid(sourcePath, 'index.json is not readable: ' + (err as Error).message);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw invalid(sourcePath, 'index.json is not valid JSON: ' + (err as Error).message);
  }
  if (!isObject(parsed)) throw invalid(sourcePath, 'index.json top level must be an object');
  if (parsed.schemaVersion !== 1) throw invalid(sourcePath, 'index.json schemaVersion must be 1');
  if (!Array.isArray(parsed.packages)) throw invalid(sourcePath, 'index.json packages must be an array');
  const packages = parsed.packages.map((entry, index) => parseEntry(entry, index, path.resolve(root), sourcePath));
  return { schemaVersion: 1, packages };
}
