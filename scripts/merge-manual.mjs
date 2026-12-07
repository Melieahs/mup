#!/usr/bin/env node
/**
 * merge-manual.mjs - reference CI-side merge of the mup-packages manual/ channel
 * (docs/submit-channel.md). Runs inside the mup repository against dist/core;
 * it never touches the mup-packages repository itself.
 *
 * Usage:
 *   node scripts/merge-manual.mjs --source <buildDir> --manual <manualDir>
 *       [--report <file>] [--arch <arch>] [--macos <major>]
 *
 * The script reads <manualDir>/manifests/*.json, validates every manifest with
 * the core checker in install phase (V1-V11 are blocking, schema included;
 * V12 os.min is a warning recorded in the report), and overlays valid manifests
 * on top of <buildDir>: manual manifests with the same id replace the converted
 * result; manual-only ids are added to the index. manual/index.json is not
 * consumed here (metadata only, see docs/submit-channel.md).
 *
 * --arch (default x86_64) and --macos (default 26) feed the install-phase
 * rules: V10/V11 block, V12 only warns.
 *
 * Exit codes: 0 merged (or nothing to do); 1 usage / dist missing;
 * 2 at least one manual manifest failed validation (CI must not publish a
 * partially merged source).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXIT = { OK: 0, USAGE: 1, INPUT: 2 };

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

function fail(code, message) {
  process.stderr.write('merge-manual: ' + message + '\n');
  process.exit(code);
}

function parseArgs(argv) {
  const options = {
    source: undefined,
    manual: undefined,
    report: undefined,
    arch: 'x86_64',
    macos: '26',
  };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    if (name === '--source') options.source = argv[++i];
    else if (name === '--manual') options.manual = argv[++i];
    else if (name === '--report') options.report = argv[++i];
    else if (name === '--arch') options.arch = argv[++i];
    else if (name === '--macos') options.macos = argv[++i];
    else if (name === '--help' || name === '-h') options.help = true;
    else fail(EXIT.USAGE, 'unknown argument: ' + name);
  }
  return options;
}

let core;
try {
  core = await import(pathToFileURL(path.join(repoRoot, 'dist', 'core', 'index.js')).href);
} catch (err) {
  fail(EXIT.USAGE, 'cannot load dist/core; run "npm run build" first: ' + (err instanceof Error ? err.message : String(err)));
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  process.stdout.write('Usage: node scripts/merge-manual.mjs --source <buildDir> --manual <manualDir> [--report <file>] [--arch <arch>] [--macos <major>]\n');
  process.exit(EXIT.OK);
}
if (options.source === undefined || options.manual === undefined) {
  fail(EXIT.USAGE, 'both --source and --manual are required');
}
if (!existsSync(options.source) || !existsSync(path.join(options.source, 'index.json'))) {
  fail(EXIT.USAGE, '--source must be a build directory containing index.json: ' + options.source);
}
if (!existsSync(options.manual) || !existsSync(path.join(options.manual, 'manifests'))) {
  fail(EXIT.USAGE, '--manual must contain manifests/: ' + options.manual);
}

const manifestsDir = path.join(options.manual, 'manifests');
const manualFiles = readdirSync(manifestsDir)
  .filter((name) => name.endsWith('.json'))
  .sort();

const report = { merged: [], skipped: [], warnings: [], sourceIndex: false };

const indexPath = path.join(options.source, 'index.json');
let index;
try {
  index = JSON.parse(readFileSync(indexPath, 'utf8'));
} catch (err) {
  fail(EXIT.INPUT, 'cannot read source index: ' + indexPath + ': ' + (err instanceof Error ? err.message : String(err)));
}
if (index === null || typeof index !== 'object' || Array.isArray(index) || !Array.isArray(index.packages)) {
  fail(EXIT.INPUT, 'source index is not a valid index object: ' + indexPath);
}
report.sourceIndex = true;

const byId = new Map();
for (const entry of index.packages) {
  if (entry !== null && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.id === 'string') {
    byId.set(entry.id, entry);
  }
}

for (const fileName of manualFiles) {
  const filePath = path.join(manifestsDir, fileName);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    report.skipped.push({ id: null, file: fileName, reason: 'invalid JSON: ' + (err instanceof Error ? err.message : String(err)) });
    continue;
  }
  // Install-phase check including the JSON schema; expectedId comes from the
  // file name (manual/manifests/<id>.json). V1-V11 block; V12 (os.min newer
  // than the host) is a warning that does not block the merge.
  const issues = core.checkManifest(manifest, {
    manifestPath: filePath,
    phase: 'install',
    hostArch: options.arch,
    osVersion: options.macos,
  });
  const blocking = issues.filter((issue) => issue.rule !== 'V12');
  const v12Warnings = issues.filter((issue) => issue.rule === 'V12');
  if (v12Warnings.length > 0) {
    report.warnings.push({ id: typeof manifest?.id === 'string' ? manifest.id : null, file: fileName,
      reason: v12Warnings.map((issue) => issue.rule + ': ' + issue.detail).join('; ') });
  }
  if (blocking.length > 0) {
    report.skipped.push({ id: typeof manifest?.id === 'string' ? manifest.id : null, file: fileName,
      reason: blocking.map((issue) => issue.rule + ': ' + issue.detail).join('; ') });
    continue;
  }
  // Overlay: copy the manifest into the build directory and refresh the
  // index entry (name/version/download follow the manual manifest).
  const id = manifest.id;
  const targetDir = path.join(options.source, 'manifests');
  mkdirSync(targetDir, { recursive: true });
  const target = path.join(targetDir, id + '.json');
  const previous = byId.get(id);
  const manifestRel = 'manifests/' + id + '.json';
  const entry = {
    ...(previous !== undefined ? previous : {}),
    id,
    name: manifest.name,
    version: manifest.version,
    manifest: manifestRel,
  };
  const primary = Array.isArray(manifest.artifacts) ? manifest.artifacts.find(
    (artifact) => artifact !== null && typeof artifact === 'object' && !Array.isArray(artifact),
  ) : undefined;
  if (primary !== undefined && primary.format !== undefined && primary.format !== 'app' && primary.format !== 'pkg') {
    entry.download = { format: primary.format };
  } else {
    delete entry.download;
  }
  writeFileSync(target, JSON.stringify(manifest, null, 2) + '\n');
  byId.set(id, entry);
  report.merged.push({ id, replaced: previous !== undefined, file: fileName });
}

if (report.merged.length > 0) {
  // Replace only the merged entries; unrelated index entries stay untouched.
  const mergedIds = new Set(report.merged.map((item) => item.id));
  index.packages = index.packages.filter(
    (entry) => !(entry !== null && typeof entry === 'object' && !Array.isArray(entry) && mergedIds.has(entry.id)),
  );
  for (const id of mergedIds) {
    index.packages.push(byId.get(id));
  }
  index.packages.sort((a, b) => {
    const left = String(a?.id ?? '');
    const right = String(b?.id ?? '');
    return left < right ? -1 : left > right ? 1 : 0;
  });
  writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n');
}

const mergedCount = report.merged.length;
const skippedCount = report.skipped.length;
if (options.report !== undefined) {
  writeFileSync(options.report, JSON.stringify(report, null, 2) + '\n');
}
process.stdout.write('merge-manual: merged=' + mergedCount + ' skipped=' + skippedCount +
  ' warnings=' + report.warnings.length +
  ' source=' + options.source + ' manual=' + options.manual + '\n');
process.exit(skippedCount > 0 ? EXIT.INPUT : EXIT.OK);
