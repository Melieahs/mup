import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { atomicWriteFile, ensureDir } from '../core/atomic.js';
import { EXIT, MupError } from '../core/errors.js';
import { isDirectory } from '../platform/fsx.js';
import { checkManifest, exitCodeForRule } from '../core/manifest.js';
import type { ManifestIssue } from '../core/manifest.js';
import type { Manifest } from '../types.js';
import { hostMacOsVersion } from './inspect.js';
import type { GenDeps } from './types.js';

export interface EmitOptions {
  out?: string;
  submit?: string;
  id: string;
  /** Validate and report the write plan without touching the filesystem. */
  dryRun?: boolean;
  /** Overwrite an existing --submit manifest even when it is equivalent. */
  force?: boolean;
}

export type SubmitState = 'would-write' | 'already-present' | 'would-overwrite' | 'conflict';

export interface EmitResult {
  path: string | null;
  warnings: string[];
  /** manual/index.json written by --submit. */
  submitIndex?: string;
  /** The submit decision; always set for --submit. */
  submitState?: SubmitState;
  /** The manifest already existed with an equivalent value. */
  alreadyPresent?: boolean;
  /** An existing manifest was (or would be) overwritten because of --force. */
  overwritten?: boolean;
  /** An existing manifest differs and --force was not given. */
  conflict?: boolean;
  /** JSON Pointers for the first 10 differences. */
  differences?: string[];
  /** Total number of differences, including those not listed. */
  differenceCount?: number;
  /** Set when the existing manifest could not be parsed as JSON. */
  comparisonError?: string;
  /** The result is a plan only; nothing was written. */
  dryRun?: boolean;
}

export interface ManifestComparison {
  equivalent: boolean;
  differences: string[];
  differenceCount: number;
  error?: string;
}

const MANIFEST_KEYS = [
  'schemaVersion', 'id', 'name', 'version', 'description', 'homepage', 'license', 'vendor',
  'upstream', 'os', 'artifacts', 'update', 'uninstall', 'notes', 'provenance',
];

const MAX_DIFFERENCES = 10;

export function serializeManifest(manifest: Manifest): string {
  const ordered: Record<string, unknown> = {};
  for (const key of MANIFEST_KEYS) {
    const value = (manifest as unknown as Record<string, unknown>)[key];
    if (value !== undefined && value !== null && value !== '') ordered[key] = value;
  }
  return JSON.stringify(ordered, null, 2) + '\n';
}

function checkPathFor(manifest: Manifest, opts: EmitOptions, deps: GenDeps): string {
  if (opts.submit !== undefined) return join(opts.submit, 'manual', 'manifests', manifest.id + '.json');
  if (opts.out !== undefined) return join(opts.out, 'manifests', manifest.id + '.json');
  return join(tmpdir(), 'mup-gen-check', manifest.id + '.json');
}

function sourceRootFor(opts: EmitOptions): string {
  return opts.submit ?? opts.out ?? join(tmpdir(), 'mup-gen-check');
}

export function validateForEmit(manifest: Manifest, opts: EmitOptions, deps: GenDeps): string[] {
  const hostOs = hostMacOsVersion(deps.run);
  const issues = checkManifest(manifest, {
    manifestPath: checkPathFor(manifest, opts, deps),
    sourceRoot: sourceRootFor(opts),
    expectedId: manifest.id,
    home: deps.home,
    hostArch: deps.hostArch,
    osVersion: hostOs,
    phase: 'load',
    allowInsecureArtifacts: false,
  });
  const warnings: string[] = [];
  const failures: ManifestIssue[] = [];
  for (const issue of issues) {
    if (issue.rule === 'V12') {
      warnings.push('warning: os.min ' + (manifest.os?.min ?? '?') + ' is newer than host macOS ' + (hostOs ?? '?'));
    } else {
      failures.push(issue);
    }
  }
  if (failures.length > 0) {
    const first = failures[0];
    const code = first.rule === 'V2' ? EXIT.RUNTIME : exitCodeForRule(first.rule);
    throw new MupError(code, 'generated manifest failed validation: ' + first.rule + ' ' + first.detail, {
      reason: failures.map((issue) => issue.rule + ': ' + issue.detail).join('; '),
      hint: 'this is a mup-gen bug or an unsupported upstream layout; report it with the command line',
    });
  }
  return warnings;
}

function readJson(path: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new MupError(EXIT.RUNTIME, 'cannot read ' + what + ': ' + path, {
      reason: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new MupError(EXIT.RUNTIME, 'corrupt ' + what + ': ' + path, {
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function cloneJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneJson);
  const record = asRecord(value);
  if (record !== null) {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) copy[key] = cloneJson(item);
    return copy;
  }
  return value;
}

/**
 * Remove the two timestamps that change on every generator run. The rest of
 * the manifest is compared as JSON values (docs/manifest-generator.md
 * section 10.3.1).
 */
export function stripVolatileTimestamps(value: unknown): unknown {
  const copy = cloneJson(value);
  const record = asRecord(copy);
  if (record === null) return copy;
  const provenance = asRecord(record.provenance);
  if (provenance !== null) delete provenance.convertedAt;
  const upstream = asRecord(record.upstream);
  if (upstream !== null) delete upstream.syncedAt;
  return copy;
}

function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function childPointer(pointer: string, segment: string): string {
  return pointer + '/' + escapePointerSegment(segment);
}

interface DiffCollector {
  items: string[];
  count: number;
}

function addDifference(collector: DiffCollector, pointer: string): void {
  collector.count += 1;
  if (collector.items.length < MAX_DIFFERENCES) collector.items.push(pointer);
}

function compareValues(a: unknown, b: unknown, pointer: string, collector: DiffCollector): void {
  if (a === null || b === null) {
    if (a !== b) addDifference(collector, pointer);
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      addDifference(collector, pointer);
      return;
    }
    const length = Math.max(a.length, b.length);
    for (let index = 0; index < length; index += 1) {
      const itemPointer = childPointer(pointer, String(index));
      if (index >= a.length || index >= b.length) {
        addDifference(collector, itemPointer);
      } else {
        compareValues(a[index], b[index], itemPointer, collector);
      }
    }
    return;
  }
  const recordA = asRecord(a);
  const recordB = asRecord(b);
  if (recordA !== null || recordB !== null) {
    if (recordA === null || recordB === null) {
      addDifference(collector, pointer);
      return;
    }
    const keys = Array.from(new Set([...Object.keys(recordA), ...Object.keys(recordB)])).sort();
    for (const key of keys) {
      const itemPointer = childPointer(pointer, key);
      if (!hasOwn(recordA, key) || !hasOwn(recordB, key)) {
        addDifference(collector, itemPointer);
      } else {
        compareValues(recordA[key], recordB[key], itemPointer, collector);
      }
    }
    return;
  }
  if (a !== b) addDifference(collector, pointer);
}

/**
 * Compare an existing manual manifest with the newly generated text.
 * A parse failure on either side is always non-equivalent; an existing
 * corrupt file is never repaired automatically.
 */
export function compareManifestText(existingText: string, generatedText: string): ManifestComparison {
  let existing: unknown;
  let generated: unknown;
  try {
    existing = JSON.parse(existingText);
  } catch {
    return {
      equivalent: false,
      differences: [],
      differenceCount: 0,
      error: 'existing manual manifest is not valid JSON',
    };
  }
  try {
    generated = JSON.parse(generatedText);
  } catch {
    return {
      equivalent: false,
      differences: [],
      differenceCount: 0,
      error: 'generated manifest is not valid JSON',
    };
  }
  const collector: DiffCollector = { items: [], count: 0 };
  compareValues(stripVolatileTimestamps(existing), stripVolatileTimestamps(generated), '', collector);
  return {
    equivalent: collector.count === 0,
    differences: collector.items,
    differenceCount: collector.count,
  };
}

/** Render a JSON Pointer for humans; the root pointer is the empty string. */
export function displayJsonPointer(pointer: string): string {
  return pointer === '' ? '(root)' : pointer;
}

function sourceHasId(repoRoot: string, id: string): boolean {
  const sourceIndex = join(repoRoot, 'source', 'index.json');
  if (!existsSync(sourceIndex)) return false;
  const parsed = asRecord(readJson(sourceIndex, 'source index'));
  const packages = parsed?.packages;
  if (!Array.isArray(packages)) return false;
  return packages.some((entry) => asRecord(entry)?.id === id);
}

interface SubmitComparisonFields {
  differences?: string[];
  differenceCount?: number;
  comparisonError?: string;
}

function comparisonFields(comparison: ManifestComparison | undefined): SubmitComparisonFields {
  if (comparison === undefined) return {};
  return {
    ...(comparison.differences.length > 0 ? { differences: comparison.differences } : {}),
    ...(comparison.differenceCount > 0 ? { differenceCount: comparison.differenceCount } : {}),
    ...(comparison.error !== undefined ? { comparisonError: comparison.error } : {}),
  };
}

function submitManifest(
  manifest: Manifest,
  repoRoot: string,
  content: string,
  deps: GenDeps,
  dryRun = false,
  force = false,
): EmitResult {
  const sourceIndex = join(repoRoot, 'source', 'index.json');
  if (!existsSync(sourceIndex)) {
    throw new MupError(EXIT.USAGE, 'not a mup-packages checkout: ' + repoRoot, {
      reason: 'missing source/index.json',
      hint: 'pass the root of the mup-packages repository',
    });
  }
  // docs/manifest-generator.md section 10.3 step 4a: the automatic source
  // always wins, and --force does not apply to this conflict.
  if (sourceHasId(repoRoot, manifest.id)) {
    throw new MupError(EXIT.RUNTIME, 'package id "' + manifest.id + '" is already provided by the automatic source', {
      hint: 'pass --id <other-id>',
    });
  }

  const target = join(repoRoot, 'manual', 'manifests', manifest.id + '.json');
  let comparison: ManifestComparison | undefined;
  let state: SubmitState = 'would-write';
  let overwrite = false;
  if (existsSync(target)) {
    const existing = readFileSync(target, 'utf8');
    comparison = compareManifestText(existing, content);
    if (comparison.equivalent && !force) {
      return {
        path: target,
        warnings: [],
        alreadyPresent: true,
        submitState: 'already-present',
        dryRun: dryRun ? true : undefined,
      };
    }
    if (!comparison.equivalent && !force) {
      return {
        path: target,
        warnings: [],
        conflict: true,
        submitState: 'conflict',
        ...comparisonFields(comparison),
        dryRun: dryRun ? true : undefined,
      };
    }
    overwrite = true;
    state = 'would-overwrite';
  }

  const indexPath = join(repoRoot, 'manual', 'index.json');
  let index: Record<string, unknown> = {};
  let packages: unknown[] = [];
  if (existsSync(indexPath)) {
    const parsed = asRecord(readJson(indexPath, 'manual index'));
    if (parsed === null) {
      throw new MupError(EXIT.RUNTIME, 'corrupt manual index: ' + indexPath);
    }
    index = { ...parsed };
    if (Array.isArray(parsed.packages)) packages = parsed.packages.slice();
  }
  const entry = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    manifest: 'manifests/' + manifest.id + '.json',
  };
  packages = packages.filter((item) => asRecord(item)?.id !== manifest.id);
  packages.push(entry);
  packages.sort((a, b) => {
    const left = String(asRecord(a)?.id ?? '');
    const right = String(asRecord(b)?.id ?? '');
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const nextIndex: Record<string, unknown> = {
    ...index,
    schemaVersion: 1,
    generatedAt: deps.now,
    packages,
  };
  const result: EmitResult = {
    path: target,
    warnings: [],
    submitIndex: indexPath,
    submitState: state,
    ...(overwrite ? { overwritten: true } : {}),
    ...comparisonFields(comparison),
  };
  if (dryRun) return { ...result, dryRun: true };
  ensureDir(dirname(target));
  ensureDir(dirname(indexPath));
  // The file written is the current, complete manifest (with fresh
  // timestamps), not the timestamp-stripped comparison value.
  atomicWriteFile(target, content);
  atomicWriteFile(indexPath, JSON.stringify(nextIndex, null, 2) + '\n');
  return result;
}

export function emitManifest(manifest: Manifest, opts: EmitOptions, deps: GenDeps): EmitResult {
  if (opts.out !== undefined && existsSync(opts.out) && !isDirectory(opts.out)) {
    throw new MupError(EXIT.USAGE, 'output path is not a directory: ' + opts.out, {
      hint: '--out must name a directory',
    });
  }
  const content = serializeManifest(manifest);
  const warnings = validateForEmit(manifest, opts, deps);
  if (opts.submit !== undefined) {
    const result = submitManifest(manifest, opts.submit, content, deps, opts.dryRun === true, opts.force === true);
    return { ...result, warnings };
  }
  if (opts.out !== undefined) {
    const target = join(opts.out, 'manifests', manifest.id + '.json');
    if (opts.dryRun === true) {
      return { path: target, warnings, dryRun: true };
    }
    ensureDir(dirname(target));
    atomicWriteFile(target, content);
    return { path: target, warnings };
  }
  return { path: null, warnings };
}
