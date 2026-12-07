#!/usr/bin/env node
/**
 * build-source.mjs - official source builder (docs/official-source.md).
 *
 * Node >= 20, zero third-party dependencies. All conversion logic lives in the
 * compiled converter (dist/converter); this script only orchestrates input,
 * validation, and idempotent output. Run "npm run build" first.
 *
 * Modes:
 *   --input <dir|file>   offline cask JSON (CI checks and tests)
 *   --casks [url]        fetch a Cask JSON endpoint (default:
 *                        https://formulae.brew.sh/api/cask.json)
 *
 * Exit codes: 0 ok; 1 usage / dist missing; 2 input error; 3 fetch error;
 * 4 write error; 5 unexpected conversion failure; 6 every cask failed.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_CASKS_URL = 'https://formulae.brew.sh/api/cask.json';
const DEFAULT_OUTPUT = 'source';
const FETCH_TIMEOUT_MS = 60_000;

const EXIT = { OK: 0, USAGE: 1, INPUT: 2, FETCH: 3, WRITE: 4, BATCH: 5, EMPTY: 6 };

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

function fail(code, message) {
  process.stderr.write('build-source: ' + message + '\n');
  process.exit(code);
}

let converter;
let core;
try {
  converter = await import(pathToFileURL(path.join(repoRoot, 'dist', 'converter', 'index.js')).href);
  core = await import(pathToFileURL(path.join(repoRoot, 'dist', 'core', 'index.js')).href);
} catch (err) {
  fail(EXIT.USAGE, 'dist/ is missing or broken; run "npm run build" first (' + (err instanceof Error ? err.message : String(err)) + ')');
}

const HELP = [
  'usage: node scripts/build-source.mjs --input <dir|file> [options]',
  '       node scripts/build-source.mjs --casks [url] [options]',
  '',
  'options:',
  '  --input <dir|file>     offline cask JSON: a file or a directory of *.json',
  '  --casks [url]          fetch a Cask JSON endpoint (default ' + DEFAULT_CASKS_URL + ')',
  '  --output <dir>         output directory (default ' + DEFAULT_OUTPUT + ')',
  '  --arch <x86_64|arm64>  target architecture (default x86_64)',
  '  --macos <major|name>   macOS major version or code name (default 26)',
  '  --limit <n>            convert only the first n casks (no pruning)',
  '  --concurrency <n>      max parallel fetches/HEAD probes (default 4, max 32)',
  '  --format-hints <file>  url -> format JSON to resolve extension-less URLs',
  '  --now <iso>            deterministic timestamp override (tests/dry runs)',
  '  --tap-git-head <sha>   upstream tap commit recorded in upstream.json (default null)',
  '  --help                 show this help',
  '',
  'outputs <output>/manifests/<id>.json, <output>/index.json,',
  '<output>/upstream.json and <output>/conversion-report.json;',
  'files are rewritten only when their content changes.',
].join('\n');

function parseArgs(argv) {
  const options = {
    input: undefined,
    casksUrl: undefined,
    output: DEFAULT_OUTPUT,
    arch: 'x86_64',
    macos: '26',
    limit: undefined,
    concurrency: 4,
    now: undefined,
    formatHintsFile: undefined,
    tapGitHead: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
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
        options.help = true;
        break;
      case '--input':
        options.input = takeValue();
        break;
      case '--casks':
        options.casksUrl = takeValue();
        if (options.casksUrl === undefined) options.casksUrl = DEFAULT_CASKS_URL;
        break;
      case '--output':
        options.output = takeValue();
        if (options.output === undefined) options.output = DEFAULT_OUTPUT;
        break;
      case '--arch':
        options.arch = takeValue();
        if (options.arch === undefined) options.arch = 'x86_64';
        break;
      case '--macos':
        options.macos = takeValue();
        if (options.macos === undefined) options.macos = '26';
        break;
      case '--limit': {
        const raw = takeValue();
        if (raw === undefined) fail(EXIT.USAGE, '--limit requires a number');
        const n = Number(raw);
        if (!Number.isSafeInteger(n) || n < 1) fail(EXIT.USAGE, '--limit must be a positive integer: ' + raw);
        options.limit = n;
        break;
      }
      case '--concurrency': {
        const raw = takeValue();
        if (raw === undefined) fail(EXIT.USAGE, '--concurrency requires a number');
        const n = Number(raw);
        if (!Number.isSafeInteger(n) || n < 1 || n > 32) fail(EXIT.USAGE, '--concurrency must be an integer in 1..32: ' + raw);
        options.concurrency = n;
        break;
      }
      case '--now':
        options.now = takeValue();
        break;
      case '--format-hints':
        options.formatHintsFile = takeValue();
        if (options.formatHintsFile === undefined) fail(EXIT.USAGE, '--format-hints requires a file path');
        break;
      case '--tap-git-head':
        options.tapGitHead = takeValue();
        if (options.tapGitHead === undefined) options.tapGitHead = null;
        break;
      default:
        fail(EXIT.USAGE, 'unknown option: ' + arg + ' (see --help)');
    }
  }
  if (options.help) return options;
  if (options.input !== undefined && options.casksUrl !== undefined) {
    fail(EXIT.USAGE, '--input and --casks are mutually exclusive');
  }
  if (options.input === undefined && options.casksUrl === undefined) {
    fail(EXIT.USAGE, 'no input selected; pass --input <dir|file> or --casks [url] (see --help)');
  }
  if (options.arch !== 'x86_64' && options.arch !== 'arm64') {
    fail(EXIT.USAGE, '--arch must be x86_64 or arm64: ' + options.arch);
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  process.stdout.write(HELP + '\n');
  process.exit(EXIT.OK);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Stable JSON text with recursively sorted object keys (for idempotent diff). */
function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function writeIfChanged(file, text) {
  try {
    if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  } catch {
    // unreadable or inconsistent existing file: fall through and rewrite it
  }
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, 'utf8');
  } catch (err) {
    fail(EXIT.WRITE, 'cannot write ' + file + ': ' + (err instanceof Error ? err.message : String(err)));
  }
  return true;
}

/** Deterministic data timestamp: the moment the underlying data is from. */
function dataTimestampOf(input) {
  let maxMs = 0;
  for (const file of input.files) {
    const ms = statSync(file).mtimeMs;
    if (ms > maxMs) maxMs = ms;
  }
  if (maxMs === 0) fail(EXIT.INPUT, 'input has no readable files');
  return new Date(maxMs).toISOString();
}

function parseNow(value) {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) fail(EXIT.USAGE, '--now must be an ISO timestamp: ' + value);
  return new Date(ms).toISOString();
}

function parseTimestampHeader(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

let casks;
let fetchedAt;
const upstreamExtra = {};

if (options.input !== undefined) {
  let input;
  try {
    input = converter.readInput(options.input);
  } catch (err) {
    const code = err && typeof err.code === 'number' ? err.code : EXIT.INPUT;
    fail(code, String(err instanceof Error ? err.message : err));
  }
  casks = input.casks;
  fetchedAt = options.now !== undefined ? parseNow(options.now) : dataTimestampOf(input);
} else {
  let response;
  try {
    response = await fetch(options.casksUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'user-agent': 'mup-build-source (official source sync)' },
    });
  } catch (err) {
    fail(EXIT.FETCH, 'cannot fetch ' + options.casksUrl + ': ' + (err instanceof Error ? err.message : String(err)));
  }
  if (!response.ok) {
    fail(EXIT.FETCH, 'upstream returned HTTP ' + response.status + ' for ' + options.casksUrl);
  }
  let text;
  try {
    text = await response.text();
  } catch (err) {
    fail(EXIT.FETCH, 'cannot read response body: ' + (err instanceof Error ? err.message : String(err)));
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    fail(EXIT.INPUT, 'upstream response is not valid JSON: ' + (err instanceof Error ? err.message : String(err)));
  }
  if (!Array.isArray(parsed)) fail(EXIT.INPUT, 'cask endpoint must return a JSON array, got: ' + typeof parsed);
  casks = parsed;
  for (let i = 0; i < parsed.length; i++) {
    if (!isRecord(parsed[i])) fail(EXIT.INPUT, 'cask entry ' + i + ' is not an object');
  }
  const etag = response.headers.get('etag');
  const lastModifiedRaw = response.headers.get('last-modified');
  if (typeof etag === 'string') upstreamExtra.etag = etag;
  if (typeof lastModifiedRaw === 'string') upstreamExtra.lastModified = lastModifiedRaw;
  fetchedAt = options.now !== undefined
    ? parseNow(options.now)
    : (parseTimestampHeader(lastModifiedRaw) ?? new Date().toISOString());
}

if (options.limit !== undefined) casks = casks.slice(0, options.limit);

// buildReport, CONVERTER_VERSION/PROTOCOL and parseMacosTarget are not
// re-exported from index.js, so import their modules directly.
const reportModule = await import(pathToFileURL(path.join(repoRoot, 'dist', 'converter', 'report.js')).href);
const mapModule = await import(pathToFileURL(path.join(repoRoot, 'dist', 'converter', 'map.js')).href);
const variants = await import(pathToFileURL(path.join(repoRoot, 'dist', 'converter', 'variants.js')).href);
const macosParsed = variants.parseMacosTarget(options.macos);
if (!macosParsed.ok) fail(EXIT.USAGE, macosParsed.message);
const macosMajor = macosParsed.major;

const convertOptions = { arch: options.arch, macos: macosMajor, now: fetchedAt };

/**
 * HEAD-based format probing (docs/cask-conversion.md 4.7): the converter
 * itself is offline and only maps URL suffixes; extension-less artifact URLs
 * are resolved here in network mode and fed back as format hints.
 */
function collectUrls(value, out) {
  if (Array.isArray(value)) {
    for (const entry of value) collectUrls(entry, out);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'url' && typeof entry === 'string' && out.length < 16) out.push(entry);
    else collectUrls(entry, out);
  }
}

async function probeFormat(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) return null;
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(30_000),
      redirect: 'follow',
      headers: { 'user-agent': 'mup-build-source (format probe)' },
    });
    if (!response.ok) return null;
    const disposition = response.headers.get('content-disposition') ?? '';
    const named = /\.(dmg|zip|pkg|tar\.gz|tgz)([";]|$)/i.exec(disposition);
    if (named) return named[1] === 'tgz' ? 'tar' : named[1];
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('x-apple-diskimage')) return 'dmg';
    if (contentType.includes('zip')) return 'zip';
    if (contentType.includes('x-newton-compatible-pkg')) return 'pkg';
    if (contentType.includes('x-tar') || contentType.includes('gzip') || contentType.includes('bzip2') || contentType.includes('x-xz')) return 'tar';
    if (contentType.includes('octet-stream') && url.split(/[?#]/)[0].toLowerCase().endsWith('.pkg')) return 'pkg';
    return null;
  } catch {
    return null;
  }
}

async function probeInParallel(urls, concurrency) {
  const hints = {};
  let cursor = 0;
  async function worker() {
    while (cursor < urls.length) {
      const url = urls[cursor++];
      const format = await probeFormat(url);
      if (format !== null) hints[url] = format;
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, urls.length); i++) workers.push(worker());
  await Promise.all(workers);
  return hints;
}

let formatHints;
if (options.formatHintsFile !== undefined) {
  try {
    formatHints = converter.readFormatHints(options.formatHintsFile);
    convertOptions.formatHints = formatHints;
  } catch (err) {
    fail(EXIT.INPUT, String(err instanceof Error ? err.message : err));
  }
}

let result;
try {
  result = converter.convertCasks(casks, convertOptions);
} catch (err) {
  fail(EXIT.BATCH, 'conversion failed for the whole batch: ' + (err instanceof Error ? (err.stack ?? err.message) : String(err)));
}

// Network mode only: resolve extension-less URLs that the offline converter
// could not classify by probing them with HEAD and re-running the batch.
let probed = 0;
if (options.input === undefined) {
  const unknownTokens = new Set(
    result.packages
      .filter((entry) => entry.status === 'failed' && typeof entry.reason === 'string' && entry.reason.startsWith('unknown-format'))
      .map((entry) => entry.token),
  );
  if (unknownTokens.size > 0) {
    const candidateUrls = [];
    for (const cask of casks) {
      const token = typeof cask.token === 'string' ? cask.token : cask.full_token;
      if (token !== undefined && unknownTokens.has(token)) {
        const urls = [];
        collectUrls(cask, urls);
        candidateUrls.push(...urls);
      }
    }
    const uniqueUrls = [...new Set(candidateUrls)];
    probed = uniqueUrls.length;
    const probedHints = await probeInParallel(uniqueUrls, options.concurrency);
    if (Object.keys(probedHints).length > 0) {
      formatHints = { ...probedHints, ...(formatHints ?? {}) };
      convertOptions.formatHints = formatHints;
      try {
        result = converter.convertCasks(casks, convertOptions);
      } catch (err) {
        fail(EXIT.BATCH, 'conversion failed for the whole batch: ' + (err instanceof Error ? (err.stack ?? err.message) : String(err)));
      }
    }
  }
}

// Post-validate every produced manifest with the core checker; a manifest that
// fails V1-V12 is downgraded to a failed entry so it never reaches the index.
for (const entry of result.packages) {
  if (entry.status !== 'ok' || entry.manifest === undefined) continue;
  const issues = core.checkManifest(entry.manifest);
  if (issues.length > 0) {
    const first = issues[0];
    entry.status = 'failed';
    entry.reason = 'manifest-validation: ' + first.rule + ' ' + first.detail;
    entry.manifest = undefined;
  }
}

const packages = result.packages;
const total = packages.length;
const okEntries = packages.filter((entry) => entry.status === 'ok');
const failedEntries = packages.filter((entry) => entry.status === 'failed');
const skippedCount = packages.filter((entry) => entry.status === 'skipped').length;

if (total > 0 && okEntries.length === 0) {
  for (const entry of failedEntries) process.stderr.write('failed: ' + entry.token + ': ' + (entry.reason ?? 'unknown') + '\n');
  fail(EXIT.EMPTY, 'no cask produced a valid manifest; refusing to write an empty source');
}

// unsupportedByFeature: how often each unsupported feature was recorded.
const unsupportedByFeature = {};
for (const entry of packages) {
  for (const feature of entry.unsupported) {
    unsupportedByFeature[feature] = (unsupportedByFeature[feature] ?? 0) + 1;
  }
}
const unsupportedTotal = Object.values(unsupportedByFeature).reduce((sum, n) => sum + n, 0);

const outDir = path.resolve(options.output);
const manifestsDir = path.join(outDir, 'manifests');
const okIds = new Set(okEntries.map((entry) => entry.manifest.id));
const indexValue = converter.buildIndex(result);
const reportValue = reportModule.buildReport(packages, convertOptions, fetchedAt);

// Order matters for the no-op rule: upstream.json is only rewritten when
// something else in source/ changed (or when its non-volatile fields differ).
let wroteSomething = false;
for (const entry of okEntries) {
  const file = path.join(manifestsDir, entry.manifest.id + '.json');
  if (writeIfChanged(file, JSON.stringify(entry.manifest, null, 2) + '\n')) wroteSomething = true;
}
if (writeIfChanged(path.join(outDir, 'index.json'), JSON.stringify(indexValue, null, 2) + '\n')) wroteSomething = true;
if (writeIfChanged(path.join(outDir, 'conversion-report.json'), JSON.stringify(reportValue, null, 2) + '\n')) wroteSomething = true;

let pruned = 0;
if (options.limit === undefined && existsSync(manifestsDir)) {
  for (const name of readdirSync(manifestsDir)) {
    if (!name.endsWith('.json')) continue;
    if (okIds.has(name.slice(0, -'.json'.length))) continue;
    try {
      rmSync(path.join(manifestsDir, name));
      pruned += 1;
      wroteSomething = true;
    } catch (err) {
      fail(EXIT.WRITE, 'cannot remove stale manifest ' + name + ': ' + (err instanceof Error ? err.message : String(err)));
    }
  }
}

function stripVolatile(value) {
  const clone = structuredClone(value);
  delete clone.fetchedAt;
  delete clone.etag;
  delete clone.lastModified;
  return clone;
}

const upstream = {
  fetchedAt,
  source: options.input !== undefined ? path.resolve(options.input) : options.casksUrl,
  tap_git_head: options.tapGitHead,
  converterVersion: mapModule.CONVERTER_VERSION,
  converterProtocol: mapModule.CONVERTER_PROTOCOL,
  arch: options.arch,
  macos: String(macosMajor),
  counts: { total, ok: okEntries.length, skipped: skippedCount, failed: failedEntries.length, unsupported: unsupportedTotal },
  unsupportedByFeature,
  ...upstreamExtra,
};

const upstreamFile = path.join(outDir, 'upstream.json');
const keepOld = !wroteSomething
  && existsSync(upstreamFile)
  && (() => {
    try {
      return stableStringify(stripVolatile(JSON.parse(readFileSync(upstreamFile, 'utf8')))) === stableStringify(stripVolatile(upstream));
    } catch {
      return false;
    }
  })();
if (!keepOld && writeIfChanged(upstreamFile, JSON.stringify(upstream, null, 2) + '\n')) wroteSomething = true;

if (failedEntries.length > 0) {
  for (const entry of failedEntries) process.stderr.write('failed: ' + entry.token + ': ' + (entry.reason ?? 'unknown') + '\n');
}

process.stdout.write(
  'build-source: total=' + total
  + ' ok=' + okEntries.length
  + ' skipped=' + skippedCount
  + ' failed=' + failedEntries.length
  + ' unsupported=' + unsupportedTotal
  + ' pruned=' + pruned
  + ' probes=' + probed
  + ' wrote=' + (keepOld ? 'nothing-new' : String(wroteSomething))
  + ' output=' + outDir
  + ' fetchedAt=' + fetchedAt
  + '\n',
);
