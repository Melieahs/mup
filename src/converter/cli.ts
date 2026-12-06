/**
 * mup-cask-convert command line (docs/cask-conversion.md 8.2).
 *
 * Exit codes: 0 ok, 1 usage, 2 input unreadable/JSON, 4 write failure,
 * 10 a package failed in --check (--strict) mode.
 */

import { spawnSync } from 'node:child_process';
import { CONVERT_EXIT, ConvertError, convertCasks, readFormatHints, readInput, writeOutputs } from './index.js';
import { CONVERTER_VERSION } from './map.js';
import { parseMacosTarget } from './variants.js';
import type { ConvertOptions, TargetArch } from './types.js';

export interface CliOptions {
  help: boolean;
  version: boolean;
  input?: string;
  output?: string;
  arch: TargetArch;
  macos?: number;
  index: boolean;
  report?: string;
  check: boolean;
  now?: string;
  formatHints?: string;
}

type ParseResult = { ok: true; options: CliOptions } | { ok: false; error: string };

const HELP_TEXT = [
  'Usage: mup-cask-convert --input <file.json|dir> --output <dir> [options]',
  '',
  'Convert Homebrew Cask JSON (formulae.brew.sh API shape) to mup manifests.',
  '',
  'Options:',
  '  --input <path>        a cask JSON file, or a directory of *.json files',
  '  --output <dir>        output directory (manifests/<id>.json written here)',
  '  --out <dir>           alias for --output',
  '  --arch <arch>         x86_64 or arm64 (default: host architecture)',
  '  --macos <major|name>  macOS major version or code name (tahoe, sequoia, ...)',
  '  --index               also write index.json (native source format)',
  '  --report <path>       report path (default: <output>/conversion-report.json)',
  '  --format-hints <file> url -> format overrides (JSON object; offline HEAD)',
  '  --check               validate and report only; write no files',
  '  --now <ISO8601>       inject the timestamp used in output (determinism)',
  '  --help, -h            show this help',
  '  --version, -v         show the converter version',
  '',
  'Exit codes: 0 ok, 1 usage, 2 unreadable input, 4 write failure, 10 failed in --check.',
].join('\n');

function hostArch(): TargetArch {
  return process.arch === 'arm64' ? 'arm64' : 'x86_64';
}

function hostMacosMajor(): number {
  try {
    const result = spawnSync('sw_vers', ['-productVersion'], { encoding: 'utf8' });
    const match = /^(\d+)/.exec(String(result.stdout ?? '').trim());
    if (match) return Number(match[1]);
  } catch {
    // fall through to the documented default
  }
  return 26;
}

function takeValue(argv: string[], index: number, name: string): { value?: string; next: number; error?: string } {
  const current = argv[index];
  const equals = current.indexOf('=');
  if (equals !== -1) {
    return { value: current.slice(equals + 1), next: index + 1 };
  }
  if (index + 1 >= argv.length) {
    return { next: index + 1, error: 'missing value for ' + name };
  }
  return { value: argv[index + 1], next: index + 2 };
}

export function parseArgs(argv: string[]): ParseResult {
  const options: CliOptions = {
    help: false,
    version: false,
    arch: hostArch(),
    index: false,
    check: false,
  };
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      index += 1;
      continue;
    }
    if (arg === '--version' || arg === '-v') {
      options.version = true;
      index += 1;
      continue;
    }
    if (arg === '--index') {
      options.index = true;
      index += 1;
      continue;
    }
    if (arg === '--check') {
      options.check = true;
      index += 1;
      continue;
    }
    const name = arg.split('=')[0];
    if (name === '--input' || name === '--output' || name === '--out' || name === '--arch' ||
        name === '--macos' || name === '--report' || name === '--now' || name === '--format-hints') {
      const taken = takeValue(argv, index, name);
      if (taken.error !== undefined) return { ok: false, error: taken.error };
      const value = taken.value ?? '';
      if (name === '--input') options.input = value;
      else if (name === '--output' || name === '--out') options.output = value;
      else if (name === '--report') options.report = value;
      else if (name === '--now') options.now = value;
      else if (name === '--format-hints') options.formatHints = value;
      else if (name === '--arch') {
        if (value !== 'x86_64' && value !== 'arm64') {
          return { ok: false, error: '--arch must be x86_64 or arm64: ' + value };
        }
        options.arch = value;
      } else if (name === '--macos') {
        const parsed = parseMacosTarget(value);
        if (!parsed.ok) return { ok: false, error: parsed.message };
        options.macos = parsed.major;
      }
      index = taken.next;
      continue;
    }
    return { ok: false, error: 'unknown option: ' + arg };
  }
  if (options.help || options.version) return { ok: true, options };
  if (options.input === undefined || options.input === '') {
    return { ok: false, error: '--input is required' };
  }
  if (options.output === undefined || options.output === '') {
    return { ok: false, error: '--output is required' };
  }
  return { ok: true, options };
}

function writeOut(line: string): void {
  process.stdout.write(line + '\n');
}

function writeErr(line: string): void {
  process.stderr.write(line + '\n');
}

function describeFailure(entry: { token: string; reason?: string }): string {
  return entry.token + ' (' + (entry.reason ?? 'failed') + ')';
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    writeErr('mup-cask-convert: ' + parsed.error);
    writeErr(HELP_TEXT);
    return CONVERT_EXIT.USAGE;
  }
  const options = parsed.options;
  if (options.help) {
    writeOut(HELP_TEXT);
    return CONVERT_EXIT.OK;
  }
  if (options.version) {
    writeOut('mup-cask-convert ' + CONVERTER_VERSION);
    return CONVERT_EXIT.OK;
  }
  try {
    const convertOptions: ConvertOptions = {
      arch: options.arch,
      macos: options.macos ?? hostMacosMajor(),
      now: options.now ?? new Date().toISOString(),
      home: process.env.HOME,
      formatHints: options.formatHints ? readFormatHints(options.formatHints) : undefined,
    };
    const input = readInput(options.input as string);
    const result = convertCasks(input.casks, convertOptions);
    const checkMode = options.check;
    writeOutputs(result, {
      outDir: options.output as string,
      index: options.index,
      reportPath: options.report,
      check: checkMode,
    });
    const ok = result.packages.filter((entry) => entry.status === 'ok').length;
    const skipped = result.packages.filter((entry) => entry.status === 'skipped').length;
    const failedPackages = result.packages.filter((entry) => entry.status === 'failed');
    writeOut(
      'Converted ' + result.packages.length + ' cask(s): ' + ok + ' ok, ' + skipped +
        ' skipped, ' + failedPackages.length + ' failed.',
    );
    if (failedPackages.length > 0) {
      for (const entry of failedPackages) writeErr('  failed: ' + describeFailure(entry));
    }
    if (checkMode) {
      if (failedPackages.length > 0) {
        writeErr('check failed: ' + failedPackages.length + ' package(s) failed');
        return CONVERT_EXIT.STRICT;
      }
      writeOut('Check passed; no files were written.');
      return CONVERT_EXIT.OK;
    }
    return CONVERT_EXIT.OK;
  } catch (err) {
    if (err instanceof ConvertError) {
      writeErr('mup-cask-convert: ' + err.message);
      return err.code;
    }
    writeErr('mup-cask-convert: ' + (err as Error).message);
    return CONVERT_EXIT.USAGE;
  }
}
