import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { EXIT, isMupError, MupError } from '../core/errors.js';
import type { ExitCode } from '../core/errors.js';
import { runCmd } from '../platform/exec.js';
import { displayJsonPointer, serializeManifest } from './emit.js';
import { generateApp, generateGithub, generateUrl } from './generate.js';
import { pushSource } from './submit.js';
import { parseArgs } from './args.js';
import type { GenDeps, GenOptions, GenResult, Io } from './types.js';

const require = createRequire(import.meta.url);

function packageVersion(): string {
  try {
    const pkg = require('../../package.json') as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : '0.5.0';
  } catch {
    return '0.5.0';
  }
}

export const MUP_GEN_VERSION = packageVersion();

const HELP = [
  'Usage:',
  '  mup-gen <github-input> [options]',
  '  mup-gen github <github-input> [options]',
  '  mup-gen app <Foo.app> --url <https-url> [options]',
  '  mup-gen url <https-artifact-url> [options]',
  '  mup-gen help',
  '  mup-gen version',
  '',
  'GitHub input may be owner/repo, https://github.com/owner/repo, a release',
  'page, or a release asset URL.',
  '',
  'url mode downloads a .dmg/.zip/.tar.gz/.iso link, inspects the app bundle',
  'inside it and writes the manifest for that exact artifact.',
  '',
  'Options:',
  '  --tag <tag>             release tag (default: latest)',
  '  --asset <regex>         pick a release asset by regular expression',
  '  --format <fmt>          dmg | zip | tar | iso for an extensionless direct asset',
  '  --arch <arch>           x86_64 | arm64 | universal (default: host)',
  '  --id <id>               override the generated package id',
  '                          (default: the repo name, or the .app name, normalized)',
  '  --out <dir>             write <dir>/manifests/<id>.json',
  '  --submit <repo-root>    write into <repo-root>/manual/ (mup-packages)',
  '  --push <owner/repo>     commit the manifest straight to a source repository',
  '  --push-dir <dir>        manifest directory inside --push repo (default manifests)',
  '  --push-branch <name>    branch for --push (default main)',
  '  --no-index              do not update the repository index.json with --push',
  '  --dry-run               preview --submit/--push without writing files',
  '  --no-inspect            skip downloading and reading the bundle',
  '  --bundle-id <id>        override the bundle identifier',
  '  --bundle-name <x.app>   override the bundle name',
  '  --url <https-url>       artifact URL (app mode, required)',
  '  --sha256 <hex>          expected artifact SHA-256 (app mode)',
  '  --archive <file.zip>    create a zip from the app (app mode)',
  '  --force                 overwrite an existing --archive or --submit manifest',
  '  --max-download-mb <n>   download cap for inspection (default 500)',
  '  --json                  machine-readable output',
  '  --quiet, -q             suppress warnings',
  '  --verbose, -v           extra diagnostics',
  '  --no-color              disable colored output',
  '  --now <iso>             fixed timestamp (tests)',
  '  --help, -h              show this help',
  '  --version               show the version',
  '',
].join('\n');

const CODE_NAMES: Record<number, string> = {
  [EXIT.OK]: 'OK',
  [EXIT.RUNTIME]: 'RUNTIME',
  [EXIT.USAGE]: 'USAGE',
  [EXIT.NOT_FOUND]: 'NOT_FOUND',
  [EXIT.VERIFY]: 'VERIFY',
  [EXIT.CANCELLED]: 'CANCELLED',
  [EXIT.LOCKED]: 'LOCKED',
  [EXIT.UNSUPPORTED]: 'UNSUPPORTED',
  [EXIT.PARTIAL]: 'PARTIAL',
};

interface ResolvedError {
  code: number;
  message: string;
  hint?: string;
  reason?: string;
}

function resolveError(err: unknown): ResolvedError {
  if (isMupError(err)) {
    return { code: err.code, message: err.message, hint: err.hint, reason: err.reason };
  }
  if (typeof err === 'object' && err !== null) {
    const candidate = err as { code?: unknown; message?: unknown; hint?: unknown; reason?: unknown };
    if (typeof candidate.code === 'number' && typeof candidate.message === 'string') {
      return {
        code: candidate.code,
        message: candidate.message,
        hint: typeof candidate.hint === 'string' ? candidate.hint : undefined,
        reason: typeof candidate.reason === 'string' ? candidate.reason : undefined,
      };
    }
  }
  return {
    code: EXIT.RUNTIME,
    message: err instanceof Error ? err.message : String(err),
  };
}

function codeName(code: number): string {
  return CODE_NAMES[code] ?? 'RUNTIME';
}

function emitError(err: unknown, json: boolean, io: Io): number {
  const resolved = resolveError(err);
  if (json) {
    const error: Record<string, string> = {
      code: codeName(resolved.code),
      message: resolved.message,
    };
    if (resolved.hint !== undefined) error.hint = resolved.hint;
    io.stdout(JSON.stringify({ ok: false, command: 'gen', error }) + '\n');
  } else {
    io.stderr('mup-gen: ' + resolved.message + '\n');
    if (resolved.reason !== undefined) io.stderr('  reason: ' + resolved.reason + '\n');
    if (resolved.hint !== undefined) io.stderr('  hint: ' + resolved.hint + '\n');
  }
  return resolved.code;
}

function defaultDeps(version: string, options: GenOptions): GenDeps {
  return {
    fetchImpl: fetch,
    run: runCmd,
    version,
    home: homedir(),
    hostArch: process.arch === 'arm64' ? 'arm64' : 'x86_64',
    now: options.now ?? new Date().toISOString(),
  };
}

function submitSteps(
  manifestPath: string,
  indexPath: string,
  repoRoot: string,
  id: string,
  version: string,
  toolVersion: string,
  overwritten: boolean,
): string[] {
  const action = overwritten ? 'update' : 'add';
  return [
    overwritten ? 'Overwrote: ' + manifestPath : 'Wrote ' + manifestPath,
    overwritten ? 'Updated: ' + indexPath : 'Updated ' + indexPath,
    '',
    'Next steps:',
    '  cd ' + repoRoot,
    '  git add manual/',
    '  git commit -m "manual: ' + action + ' ' + id + ' ' + version + '"',
    '  git push origin HEAD:manual/' + id,
    '  gh pr create --title "manual: ' + action + ' ' + id + ' ' + version + '" --body "Generated by mup-gen ' + toolVersion + '"',
  ];
}

function conflictReason(result: GenResult): string {
  if (result.comparisonError !== undefined) return result.comparisonError;
  const shown = (result.differences ?? []).map(displayJsonPointer);
  const total = result.differenceCount ?? shown.length;
  if (total > shown.length) shown.push('... and ' + (total - shown.length) + ' more');
  return shown.length > 0 ? 'differences: ' + shown.join(', ') : 'the existing manifest is different';
}

function conflictError(result: GenResult): MupError {
  return new MupError(EXIT.RUNTIME, 'manual manifest already exists with different content: ' + result.path, {
    reason: conflictReason(result),
    hint: 're-run with --force to overwrite',
  });
}

function emitSuccess(result: GenResult, options: GenOptions, deps: GenDeps, io: Io): number {
  if (result.submitState === 'conflict') {
    if (options.dryRun && !options.json) {
      io.stdout('Dry run: no files written\n');
      io.stdout('Conflict: ' + result.path + '\n');
      const shown = result.differences ?? [];
      for (const pointer of shown) io.stdout('  ' + displayJsonPointer(pointer) + '\n');
      const total = result.differenceCount ?? shown.length;
      if (total > shown.length) io.stdout('  ... and ' + (total - shown.length) + ' more\n');
      if (result.comparisonError !== undefined) io.stdout('  reason: ' + result.comparisonError + '\n');
      io.stdout('  hint: re-run with --force to overwrite\n');
      return EXIT.RUNTIME;
    }
    return emitError(conflictError(result), options.json, io);
  }
  if (options.json) {
    io.stdout(JSON.stringify({
      ok: true,
      command: 'gen',
      data: {
        manifest: result.manifest,
        path: result.path,
        warnings: result.warnings,
        ...(options.dryRun ? { dryRun: true } : {}),
        ...(result.submitState !== undefined ? { submitState: result.submitState } : {}),
        ...(result.alreadyPresent === true ? { alreadyPresent: true } : {}),
        ...(result.overwritten === true ? { overwritten: true } : {}),
        ...(result.differences !== undefined ? { differences: result.differences } : {}),
        ...(result.differenceCount !== undefined ? { differenceCount: result.differenceCount } : {}),
        ...(result.comparisonError !== undefined ? { comparisonError: result.comparisonError } : {}),
      },
    }) + '\n');
    return EXIT.OK;
  }
  if (!options.quiet) {
    for (const warning of result.warnings) io.stderr(warning + '\n');
  }
  if (options.dryRun) {
    const content = serializeManifest(result.manifest);
    const digest = createHash('sha256').update(content).digest('hex');
    io.stdout('Dry run: no files written\n');
    if (result.path !== null && result.submitState === 'already-present') {
      io.stdout('Already present: ' + result.path + ' (dry run; no files written)\n');
      return EXIT.OK;
    }
    if (result.path !== null && result.submitState === 'would-overwrite') {
      io.stdout('Would overwrite ' + result.path + '\n');
    } else if (result.path !== null) {
      io.stdout('Would write ' + result.path + ' (' + Buffer.byteLength(content) + ' bytes, sha256 ' + digest + ')\n');
    }
    if (result.submitIndex !== undefined) {
      io.stdout('Would update ' + result.submitIndex + ' (' + result.manifest.id + ' ' + result.manifest.version + ')\n');
    }
    return EXIT.OK;
  }
  if (options.submit !== undefined) {
    if (result.alreadyPresent === true) {
      io.stdout('Already present: ' + result.path + '\n');
      return EXIT.OK;
    }
    const steps = submitSteps(
      result.path ?? '',
      result.submitIndex ?? options.submit + '/manual/index.json',
      options.submit,
      result.manifest.id,
      result.manifest.version,
      deps.version,
      result.overwritten === true,
    );
    for (const line of steps) io.stdout(line + '\n');
    return EXIT.OK;
  }
  if (result.path !== null) {
    io.stdout('Wrote ' + result.path + '\n');
    return EXIT.OK;
  }
  io.stdout(serializeManifest(result.manifest));
  return EXIT.OK;
}

async function emitPushed(
  result: GenResult,
  options: GenOptions,
  deps: GenDeps,
  io: Io,
): Promise<number> {
  const pushed = await pushSource(result.manifest, {
    repo: options.push,
    branch: options.pushBranch,
    dir: options.pushDir,
    index: !options.pushNoIndex,
    force: options.force,
    dryRun: options.dryRun,
  }, deps);
  if (options.json) {
    io.stdout(JSON.stringify({
      ok: true,
      command: 'gen',
      data: {
        manifest: result.manifest,
        pushed,
        warnings: result.warnings,
        ...(options.dryRun ? { dryRun: true } : {}),
      },
    }) + '\n');
    return EXIT.OK;
  }
  if (!options.quiet) {
    for (const warning of pushed.warnings) io.stderr(warning + '\n');
  }
  if (options.dryRun) {
    io.stdout('Dry run: no files written\n');
    io.stdout('Would push ' + result.manifest.id + ' ' + result.manifest.version + ' to ' + pushed.repo + '@' + pushed.branch + '\n');
    for (const file of pushed.files) io.stdout('  ' + file.action + ' ' + file.path + '\n');
    return EXIT.OK;
  }
  if (pushed.alreadyPresent === true) {
    io.stdout('Already present: ' + pushed.repo + '@' + pushed.branch + ' ' + (pushed.files[0]?.path ?? '') + '\n');
    return EXIT.OK;
  }
  io.stdout('Pushed ' + result.manifest.id + ' ' + result.manifest.version + ' to ' + pushed.repo + '@' + pushed.branch + '\n');
  for (const file of pushed.files) io.stdout('  ' + file.action + ' ' + file.path + '\n');
  io.stdout('Commit: ' + (pushed.commitUrl ?? pushed.commitSha ?? '') + '\n');
  return EXIT.OK;
}

export interface RunOptions {
  io?: Io;
  deps?: Partial<GenDeps>;
}

export async function runGenerator(argv: string[], options: RunOptions = {}): Promise<number> {
  const io: Io = options.io ?? {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  };
  const jsonRequested = argv.some((token) => token === '--json');
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    return emitError(err, jsonRequested, io);
  }
  if (parsed.help || parsed.mode === 'help') {
    io.stdout(HELP);
    return EXIT.OK;
  }
  if (parsed.version || parsed.mode === 'version') {
    io.stdout('mup-gen ' + (options.deps?.version ?? MUP_GEN_VERSION) + '\n');
    return EXIT.OK;
  }
  const opts = parsed.options;
  if (process.platform !== 'darwin') {
    return emitError(new MupError(EXIT.UNSUPPORTED, 'mup-gen requires macOS'), opts.json, io);
  }
  const deps: GenDeps = { ...defaultDeps(options.deps?.version ?? MUP_GEN_VERSION, opts), ...options.deps };
  if (opts.now !== undefined) deps.now = opts.now;
  if (parsed.input === undefined) {
    return emitError(new MupError(EXIT.USAGE, 'missing input'), opts.json, io);
  }
  const warnings: string[] = [];
  try {
    const result = parsed.mode === 'app'
      ? await generateApp(parsed.input, opts, deps, warnings)
      : parsed.mode === 'url'
        ? await generateUrl(parsed.input, opts, deps, warnings)
        : await generateGithub(parsed.input, opts, deps, warnings);
    if (opts.push !== undefined) return await emitPushed(result, opts, deps, io);
    return emitSuccess(result, opts, deps, io);
  } catch (err) {
    return emitError(err, opts.json, io);
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const onSigint = (): void => {
    process.stderr.write('mup-gen: interrupted\n');
    process.exit(EXIT.CANCELLED);
  };
  process.once('SIGINT', onSigint);
  try {
    return await runGenerator(argv);
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}

export type { ExitCode };
