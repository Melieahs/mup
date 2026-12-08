/**
 * Conversion orchestration: read cask input, assign ids, convert, and write
 * manifests/index/report. No network access and no third-party dependencies.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Manifest, RepoIndex, RepoIndexEntry } from '../types.js';
import { mapCask } from './map.js';
import { buildReport, type ConversionReport } from './report.js';
import type { CaskObject, ConversionResult, ConvertOptions, ConvertedPackage } from './types.js';
import { asString, isRecord } from './types.js';

/** Converter-specific exit codes (docs 8.2). */
export const CONVERT_EXIT = {
  OK: 0,
  USAGE: 1,
  INPUT: 2,
  FETCH: 3,
  WRITE: 4,
  STRICT: 10,
} as const;

export class ConvertError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = 'ConvertError';
    this.code = code;
  }
}

export interface SourceIndexEntry extends RepoIndexEntry {
  download?: { format: string };
}

export interface SourceIndex extends RepoIndex {
  generatedAt: string;
  arch: string;
  packages: SourceIndexEntry[];
}

function tokenOf(cask: CaskObject): string | undefined {
  const token = asString(cask.token) ?? asString(cask.full_token);
  return token === undefined || token.trim() === '' ? undefined : token.trim();
}

function normalizeIdBase(raw: string): string {
  let value = raw.toLowerCase();
  if (/^[a-z0-9][a-z0-9._-]*$/.test(value)) return value;
  value = value.replace(/\++/g, '+');
  value = value.replace(/\+/g, '-plus');
  value = value.replace(/[^a-z0-9._-]/g, '-');
  value = value.replace(/-+/g, '-');
  value = value.replace(/^[^a-z0-9]+/, '');
  value = value.replace(/[^a-z0-9]+$/, '');
  return value;
}

function hashFragment(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 8);
}

export interface IdAssignment {
  id: string;
  skipReason?: string;
}

interface ParsedToken {
  token: string;
  baseId: string;
  versioned: boolean;
}

function parseToken(token: string): ParsedToken | undefined {
  const versioned = token.includes('@');
  const base = versioned ? token.slice(0, token.indexOf('@')) : token;
  const baseId = normalizeIdBase(base);
  if (baseId === '') return undefined;
  return { token, baseId, versioned };
}

/**
 * Assign a unique, deterministic mup id to every token (docs 3.3):
 * plain tokens keep their id, "@version" tokens fall back to the plain one,
 * and a sanitized collision gets a short sha256 suffix.
 */
export function assignIds(tokens: string[]): Map<string, IdAssignment> {
  const unique: string[] = [];
  for (const token of tokens) {
    if (!unique.includes(token)) unique.push(token);
  }
  const parsed: ParsedToken[] = [];
  const result = new Map<string, IdAssignment>();
  for (const token of unique) {
    const entry = parseToken(token);
    if (entry === undefined) {
      result.set(token, { id: '<invalid>', skipReason: 'invalid-token' });
      continue;
    }
    parsed.push(entry);
  }
  const groups = new Map<string, ParsedToken[]>();
  for (const entry of parsed) {
    const list = groups.get(entry.baseId) ?? [];
    list.push(entry);
    groups.set(entry.baseId, list);
  }
  const used = new Set<string>();
  for (const [baseId, group] of groups) {
    const plain = group
      .filter((entry) => !entry.versioned)
      .sort((left, right) => (left.token < right.token ? -1 : left.token > right.token ? 1 : 0));
    const versioned = group
      .filter((entry) => entry.versioned)
      .sort((left, right) => (left.token < right.token ? -1 : left.token > right.token ? 1 : 0));
    if (plain.length > 0) {
      plain.forEach((entry, index) => {
        if (index === 0 && !used.has(baseId)) {
          used.add(baseId);
          result.set(entry.token, { id: baseId });
        } else {
          const id = baseId + '-' + hashFragment(entry.token);
          used.add(id);
          result.set(entry.token, { id });
        }
      });
      for (const entry of versioned) {
        result.set(entry.token, { id: baseId, skipReason: 'duplicate-base-id' });
      }
    } else {
      versioned.forEach((entry, index) => {
        if (index === 0 && !used.has(baseId)) {
          used.add(baseId);
          result.set(entry.token, { id: baseId });
        } else {
          const id = baseId + '-' + hashFragment(entry.token);
          used.add(id);
          result.set(entry.token, { id });
        }
      });
    }
  }
  return result;
}

/** Convert an in-memory list of casks (order preserved in the report). */
export function convertCasks(casks: CaskObject[], options: ConvertOptions): ConversionResult {
  const tokens = casks.map((cask) => tokenOf(cask));
  const ids = assignIds(tokens.filter((entry): entry is string => entry !== undefined));
  const packages: ConvertedPackage[] = [];
  const seen = new Set<string>();
  casks.forEach((cask, index) => {
    const token = tokens[index];
    if (token === undefined) {
      packages.push({
        token: '<missing-' + index + '>',
        id: '<missing-' + index + '>',
        status: 'failed',
        reason: 'missing-token',
        variant: 'base',
        unsupported: [],
      });
      return;
    }
    if (seen.has(token)) {
      const assigned = ids.get(token);
      packages.push({
        token,
        id: assigned?.id ?? token,
        status: 'skipped',
        reason: 'duplicate-token',
        variant: 'base',
        unsupported: [],
      });
      return;
    }
    seen.add(token);
    const assigned = ids.get(token);
    if (assigned === undefined || assigned.skipReason !== undefined) {
      packages.push({
        token,
        id: assigned?.id ?? token,
        status: 'skipped',
        reason: assigned?.skipReason ?? 'invalid-token',
        variant: 'base',
        unsupported: [],
      });
      return;
    }
    const mapped = mapCask({ token, id: assigned.id, cask, options });
    packages.push(mapped.package);
  });
  return { options, packages, generatedAt: options.now };
}

export interface ReadInputResult {
  casks: CaskObject[];
  files: string[];
}

function readJsonFile(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new ConvertError(CONVERT_EXIT.INPUT, 'cannot read input file ' + file + ': ' + (err as Error).message);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ConvertError(CONVERT_EXIT.INPUT, 'invalid JSON in ' + file + ': ' + (err as Error).message);
  }
}

function collectCasks(file: string, parsed: unknown, out: CaskObject[]): void {
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (!isRecord(entry)) {
        throw new ConvertError(CONVERT_EXIT.INPUT, 'invalid cask in ' + file + ': array entries must be objects');
      }
      out.push(entry);
    }
    return;
  }
  if (!isRecord(parsed)) {
    throw new ConvertError(CONVERT_EXIT.INPUT, 'invalid cask in ' + file + ': expected an object or an array of objects');
  }
  out.push(parsed);
}

/** Read a single cask file or every *.json file inside a directory. */
export function readInput(inputPath: string): ReadInputResult {
  const resolved = path.resolve(inputPath);
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    throw new ConvertError(CONVERT_EXIT.INPUT, 'input not found: ' + inputPath);
  }
  const casks: CaskObject[] = [];
  const files: string[] = [];
  if (stat.isDirectory()) {
    const entries = readdirSync(resolved)
      .filter((entry) => entry.toLowerCase().endsWith('.json'))
      .sort();
    for (const entry of entries) {
      const file = path.join(resolved, entry);
      if (!statSync(file).isFile()) continue;
      collectCasks(file, readJsonFile(file), casks);
      files.push(file);
    }
    if (files.length === 0) {
      throw new ConvertError(CONVERT_EXIT.INPUT, 'no *.json cask files in directory: ' + inputPath);
    }
  } else {
    collectCasks(resolved, readJsonFile(resolved), casks);
    files.push(resolved);
  }
  return { casks, files };
}

/** Build the native-source index entry list (sorted by id for determinism). */
export function buildIndex(result: ConversionResult): SourceIndex {
  const packages: SourceIndexEntry[] = result.packages
    .filter((entry) => entry.status === 'ok' && entry.manifest !== undefined)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map((entry) => {
      const manifest = entry.manifest as Manifest;
      const row: SourceIndexEntry = {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        manifest: 'manifests/' + manifest.id + '.json',
      };
      if (entry.format !== undefined && entry.format !== null && entry.format !== 'pkg') {
        row.download = { format: entry.format };
      }
      return row;
    });
  return {
    schemaVersion: 1,
    generatedAt: result.generatedAt,
    arch: result.options.arch,
    packages,
  };
}

/** Read an optional url -> format hints file (offline HEAD replacement). */
export function readFormatHints(file: string): Record<string, string> {
  const parsed = readJsonFile(file);
  if (!isRecord(parsed)) {
    throw new ConvertError(CONVERT_EXIT.INPUT, 'format hints must be a JSON object: ' + file);
  }
  const hints: Record<string, string> = {};
  for (const [url, value] of Object.entries(parsed)) {
    if (typeof value === 'string' && ['dmg', 'zip', 'tar', 'pkg', 'iso'].includes(value)) {
      hints[url] = value;
    }
  }
  return hints;
}

export interface WriteOptions {
  outDir: string;
  index: boolean;
  reportPath?: string;
  check: boolean;
}

export interface WriteSummary {
  manifests: string[];
  indexPath?: string;
  reportPath: string;
}

function writeJson(file: string, value: unknown): void {
  try {
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
  } catch (err) {
    throw new ConvertError(CONVERT_EXIT.WRITE, 'cannot write ' + file + ': ' + (err as Error).message);
  }
}

function ensureDir(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new ConvertError(CONVERT_EXIT.WRITE, 'cannot create directory ' + dir + ': ' + (err as Error).message);
  }
}

/**
 * Write manifests, an optional native-source index.json, and the report.
 * In --check mode nothing is written except the returned summary.
 */
export function writeOutputs(result: ConversionResult, options: WriteOptions): WriteSummary {
  const outDir = path.resolve(options.outDir);
  const reportPath = options.reportPath ?? path.join(outDir, 'conversion-report.json');
  const summary: WriteSummary = { manifests: [], reportPath };
  if (options.check) {
    return summary;
  }
  ensureDir(outDir);
  const manifestsDir = path.join(outDir, 'manifests');
  ensureDir(manifestsDir);
  for (const entry of result.packages) {
    if (entry.status !== 'ok' || entry.manifest === undefined) continue;
    const file = path.join(manifestsDir, entry.manifest.id + '.json');
    writeJson(file, entry.manifest);
    summary.manifests.push(file);
  }
  if (options.index) {
    const indexPath = path.join(outDir, 'index.json');
    writeJson(indexPath, buildIndex(result));
    summary.indexPath = indexPath;
  }
  ensureDir(path.dirname(reportPath));
  writeJson(reportPath, buildReport(result.packages, result.options, result.generatedAt));
  return summary;
}

/** Convenience: convert a report to JSON text (deterministic formatting). */
export function reportText(report: ConversionReport): string {
  return JSON.stringify(report, null, 2) + '\n';
}
