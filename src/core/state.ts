/**
 * state/installed.json handling (requirements section 3.5).
 *
 * A missing file is an empty state (read-only commands must not create it).
 * A corrupt file is a RUNTIME error: silently forgetting installed packages
 * would let remove/install operate on the wrong reality. Individual record
 * fields are validated by the consuming command (list/remove), not here, so one
 * damaged entry cannot make the whole state unreadable.
 */

import { existsSync, readFileSync } from 'node:fs';
import type { InstalledRecord, InstalledState } from '../types.js';
import { EXIT, MupError } from './errors.js';
import { atomicWriteJson, ensureDir } from './atomic.js';
import { resolveRoot, rootPaths } from './paths.js';

export function emptyState(): InstalledState {
  return { schemaVersion: 1, packages: {} };
}

function corrupt(filePath: string, detail: string): MupError {
  return new MupError(EXIT.RUNTIME, 'corrupt state file: ' + filePath, {
    reason: detail,
    hint: 'inspect ' + filePath + '; keep a backup before repairing it by hand',
  });
}

/** Parse and structurally validate an installed.json document. */
export function validateState(value: unknown, filePath = 'installed.json'): InstalledState {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw corrupt(filePath, 'top level must be a JSON object');
  }
  const obj = value as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw corrupt(filePath, 'schemaVersion must be 1 (found ' + JSON.stringify(obj.schemaVersion) + ')');
  }
  const packages = obj.packages;
  if (packages === null || typeof packages !== 'object' || Array.isArray(packages)) {
    throw corrupt(filePath, 'packages must be an object');
  }
  return obj as unknown as InstalledState;
}

/** Load installed.json; missing file yields empty state. */
export function loadState(root: string = resolveRoot()): InstalledState {
  const filePath = rootPaths(root).stateFile;
  if (!existsSync(filePath)) return emptyState();
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw corrupt(filePath, (err as Error).message);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw corrupt(filePath, (err as Error).message);
  }
  return validateState(parsed, filePath);
}

/** Atomically persist installed.json, creating $MUP_ROOT/state if needed. */
export function saveState(state: InstalledState, root: string = resolveRoot()): void {
  const paths = rootPaths(root);
  ensureDir(paths.stateDir);
  atomicWriteJson(paths.stateFile, state);
}

export function getInstalled(state: InstalledState, id: string): InstalledRecord | undefined {
  return state.packages[id];
}

/** Immutable set: returns a new state object, leaving the input untouched. */
export function setInstalled(state: InstalledState, id: string, record: InstalledRecord): InstalledState {
  return { ...state, packages: { ...state.packages, [id]: record } };
}

/** Immutable remove; returns null when the package was not present. */
export function removeInstalled(state: InstalledState, id: string): InstalledState | null {
  if (!(id in state.packages)) return null;
  const packages = { ...state.packages };
  delete packages[id];
  return { ...state, packages };
}

/** Ids in lexical order (deterministic output for list). */
export function installedIds(state: InstalledState): string[] {
  return Object.keys(state.packages).sort();
}
