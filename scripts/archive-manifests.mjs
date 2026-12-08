#!/usr/bin/env node
/**
 * archive-manifests.mjs - version archive for the official mup source
 * (docs/repo-design.md §10).
 *
 * Node >= 20, zero third-party dependencies; never imports dist/.
 *
 * Usage:
 *   node scripts/archive-manifests.mjs --source <source-dir> --archive <archive-dir>
 *       [--now <iso>]
 *
 * Every manifest in <source>/manifests/*.json is copied once to
 * <archive>/manifests/<id>/<version>.json and never overwritten, so versions
 * that later disappear from source/ stay installable. <archive>/index.json is
 * rebuilt from the archive tree with versions newest-first. Re-runs are
 * idempotent: when nothing changed the existing bytes (and generatedAt) are
 * kept.
 *
 * Exit codes: 0 ok (including skipped manifests / nothing to do); 1 usage;
 * 2 input error; 3 write error.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const EXIT = { OK: 0, USAGE: 1, INPUT: 2, WRITE: 3 };

function fail(code, message) {
  process.stderr.write('archive-manifests: ' + message + '\n');
  process.exit(code);
}

const HELP = [
  'usage: node scripts/archive-manifests.mjs --source <source-dir> --archive <archive-dir> [--now <iso>]',
  '',
  'copies every <source>/manifests/*.json to <archive>/manifests/<id>/<version>.json',
  'once (existing entries are never overwritten) and rebuilds <archive>/index.json',
  'as { schemaVersion: 1, generatedAt, packages: [{ id, versions }] } with versions',
  'newest-first. Entries whose source disappeared are kept.',
  '',
  'options:',
  '  --source <dir>   build-source.mjs output directory (required)',
  '  --archive <dir>  archive directory (required; created when missing)',
  '  --now <iso>      deterministic generatedAt override (tests/dry runs)',
  '  --help           show this help',
].join('\n');

function parseArgs(argv) {
  const options = { source: undefined, archive: undefined, now: undefined, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let name = arg;
    let value;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq !== -1) {
      name = arg.slice(0, eq);
      value = arg.slice(eq + 1);
    }
    const takeValue = () => {
      if (value !== undefined) return value;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) return undefined;
      i += 1;
      return next;
    };
    switch (name) {
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--source':
        options.source = takeValue();
        break;
      case '--archive':
        options.archive = takeValue();
        break;
      case '--now':
        options.now = takeValue();
        break;
      default:
        fail(EXIT.USAGE, 'unknown option: ' + arg + ' (see --help)');
    }
  }
  return options;
}

// Manifest id/version become path segments. Kept in sync with VERSION_PATTERN
// in src/core/version.ts (this script is a plain .mjs and cannot import TS):
// the first character is alphanumeric, so ".", ".." and path separators are
// rejected and nothing can escape <archive>/manifests/<id>/.
const SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

/**
 * Version ordering copied from compareVersions in src/core/version.ts (12
 * lines, kept dependency-free by design): numeric segments compare
 * numerically, non-numeric segments as strings, missing segments count as
 * zero, one leading "v" is ignored.
 */
function normalizeVersion(version) {
  const trimmed = version.trim().replace(/^[vV]/, '');
  return trimmed === '' ? ['0'] : trimmed.split('.');
}

function isNumeric(segment) {
  return /^[0-9]+$/.test(segment);
}

function compareVersions(a, b) {
  const left = normalizeVersion(a);
  const right = normalizeVersion(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const l = left[i] ?? '0';
    const r = right[i] ?? '0';
    if (l === r) continue;
    if (isNumeric(l) && isNumeric(r)) {
      const ln = Number(l);
      const rn = Number(r);
      if (ln !== rn) return ln < rn ? -1 : 1;
      continue;
    }
    return l < r ? -1 : 1;
  }
  return 0;
}

/** Newest first; equal-comparing versions fall back to lexical order so the
 * index is deterministic regardless of readdir order. */
function compareVersionsDesc(a, b) {
  const byVersion = compareVersions(b, a);
  if (byVersion !== 0) return byVersion;
  return a < b ? 1 : a > b ? -1 : 0;
}

/** Write text only when it differs; keeps bytes (and mtime) stable on no-op. */
function writeIfChanged(file, text) {
  try {
    if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  } catch {
    // unreadable/inconsistent existing file: fall through and rewrite it
  }
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, 'utf8');
  } catch (err) {
    fail(EXIT.WRITE, 'cannot write ' + file + ': ' + (err instanceof Error ? err.message : String(err)));
  }
  return true;
}

function parseNow(value) {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) fail(EXIT.USAGE, '--now must be an ISO timestamp: ' + value);
  return new Date(ms).toISOString();
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  process.stdout.write(HELP + '\n');
  process.exit(EXIT.OK);
}
if (options.source === undefined || options.archive === undefined) {
  fail(EXIT.USAGE, 'both --source and --archive are required (see --help)');
}

const sourceDir = path.resolve(options.source);
const archiveDir = path.resolve(options.archive);
const now = options.now !== undefined ? parseNow(options.now) : new Date().toISOString();

if (!existsSync(sourceDir)) fail(EXIT.INPUT, '--source does not exist: ' + sourceDir);

const sourceManifestsDir = path.join(sourceDir, 'manifests');
const archiveManifestsDir = path.join(archiveDir, 'manifests');

const sourceFiles = existsSync(sourceManifestsDir)
  ? readdirSync(sourceManifestsDir).filter((name) => name.endsWith('.json')).sort()
  : [];

// Read every source manifest once; id/version come from the JSON body (not the
// file name), exactly like the client does.
const candidates = [];
const seenKeys = new Set();
let skipped = 0;
for (const fileName of sourceFiles) {
  const file = path.join(sourceManifestsDir, fileName);
  let bytes;
  let manifest;
  try {
    bytes = readFileSync(file);
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    skipped += 1;
    process.stderr.write('skipped: ' + fileName + ': ' + (err instanceof Error ? err.message : String(err)) + '\n');
    continue;
  }
  const id = isRecord(manifest) ? manifest.id : undefined;
  const version = isRecord(manifest) ? manifest.version : undefined;
  if (typeof id !== 'string' || !SEGMENT_PATTERN.test(id)) {
    skipped += 1;
    process.stderr.write('skipped: ' + fileName + ': invalid id ' + JSON.stringify(id) + '\n');
    continue;
  }
  if (typeof version !== 'string' || !SEGMENT_PATTERN.test(version)) {
    skipped += 1;
    process.stderr.write('skipped: ' + fileName + ': invalid version ' + JSON.stringify(version) + '\n');
    continue;
  }
  const key = id + '\u0000' + version;
  if (seenKeys.has(key)) {
    skipped += 1;
    process.stderr.write('skipped: ' + fileName + ': duplicate ' + id + '@' + version + '\n');
    continue;
  }
  seenKeys.add(key);
  candidates.push({ id, version, file, bytes });
}

// Archive first-seen versions; existing entries keep their original bytes.
let archived = 0;
let unchanged = 0;
for (const candidate of candidates) {
  const target = path.join(archiveManifestsDir, candidate.id, candidate.version + '.json');
  if (existsSync(target)) {
    unchanged += 1;
    continue;
  }
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, candidate.bytes);
  } catch (err) {
    fail(EXIT.WRITE, 'cannot archive ' + candidate.file + ': ' + (err instanceof Error ? err.message : String(err)));
  }
  archived += 1;
}

// Rebuild the index from the archive tree, never from source, so ids/versions
// dropped upstream survive.
const versionsById = new Map();
if (existsSync(archiveManifestsDir)) {
  for (const id of readdirSync(archiveManifestsDir).sort()) {
    if (!SEGMENT_PATTERN.test(id)) continue;
    const idDir = path.join(archiveManifestsDir, id);
    let isDirectory = false;
    try {
      isDirectory = statSync(idDir).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) continue;
    const versions = [];
    for (const fileName of readdirSync(idDir)) {
      if (!fileName.endsWith('.json')) continue;
      const version = fileName.slice(0, -'.json'.length);
      if (!SEGMENT_PATTERN.test(version)) continue;
      versions.push(version);
    }
    if (versions.length > 0) versionsById.set(id, versions.sort(compareVersionsDesc));
  }
}

const packages = [...versionsById.keys()].sort().map((id) => ({ id, versions: versionsById.get(id) }));

function samePackages(existing) {
  if (!Array.isArray(existing) || existing.length !== packages.length) return false;
  for (let i = 0; i < existing.length; i += 1) {
    const entry = existing[i];
    if (!isRecord(entry) || entry.id !== packages[i].id || !Array.isArray(entry.versions)) return false;
    if (entry.versions.length !== packages[i].versions.length) return false;
    for (let j = 0; j < entry.versions.length; j += 1) {
      if (entry.versions[j] !== packages[i].versions[j]) return false;
    }
  }
  return true;
}

// Keep generatedAt (and therefore the file bytes) when the archive did not
// change; a re-run with a different --now must still be a byte-level no-op.
const indexPath = path.join(archiveDir, 'index.json');
let generatedAt = now;
if (existsSync(indexPath)) {
  try {
    const previous = JSON.parse(readFileSync(indexPath, 'utf8'));
    if (isRecord(previous)
      && previous.schemaVersion === 1
      && typeof previous.generatedAt === 'string'
      && !Number.isNaN(Date.parse(previous.generatedAt))
      && samePackages(previous.packages)) {
      generatedAt = previous.generatedAt;
    }
  } catch {
    // unreadable/inconsistent index: rewrite it below
  }
}

writeIfChanged(indexPath, JSON.stringify({ schemaVersion: 1, generatedAt, packages }, null, 2) + '\n');

process.stdout.write(
  'archive-manifests: archived=' + archived
  + ' unchanged=' + unchanged
  + ' skipped=' + skipped
  + ' indexEntries=' + packages.length
  + ' archive=' + archiveDir
  + ' generatedAt=' + generatedAt
  + '\n',
);
