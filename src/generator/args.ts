import { EXIT } from '../core/errors.js';
import { ID_PATTERN } from '../core/id.js';
import type { Arch } from '../types.js';
import type { GenOptions, ParsedArgs } from './types.js';

const VALUE_FLAGS: Record<string, keyof GenOptions | 'none'> = {
  '--json': 'none',
  '--quiet': 'none',
  '--verbose': 'none',
  '--no-color': 'none',
  '--help': 'none',
  '--version': 'none',
  '--now': 'now',
  '--tag': 'tag',
  '--asset': 'assetPattern',
  '--format': 'format',
  '--arch': 'arch',
  '--id': 'id',
  '--out': 'out',
  '--no-inspect': 'none',
  '--url': 'url',
  '--sha256': 'sha256',
  '--archive': 'archive',
  '--submit': 'submit',
  '--push': 'push',
  '--push-dir': 'pushDir',
  '--push-branch': 'pushBranch',
  '--no-index': 'none',
  '--dry-run': 'none',
  '--bundle-id': 'bundleId',
  '--bundle-name': 'bundleName',
  '--force': 'none',
  '--max-download-mb': 'maxDownloadMb',
};

const BOOLEAN_FLAGS = new Set([
  '--json', '--quiet', '--verbose', '--no-color', '--help', '--version',
  '--no-inspect', '--force', '--dry-run', '--no-index',
]);

const SHORT_FLAGS: Record<string, string> = { '-q': '--quiet', '-v': '--verbose', '-h': '--help' };

function usage(message: string, hint?: string): never {
  const err = new Error(message) as Error & { code?: number; hint?: string };
  err.code = EXIT.USAGE;
  err.hint = hint;
  throw err;
}

function takeValue(argv: string[], index: number, flag: string): { value: string; next: number } {
  const current = argv[index];
  const eq = current.indexOf('=');
  if (eq >= 0) {
    const value = current.slice(eq + 1);
    if (value.length === 0) usage('option ' + flag + ' requires a value');
    return { value, next: index + 1 };
  }
  const next = index + 1;
  if (next >= argv.length || argv[next].startsWith('-')) {
    usage('option ' + flag + ' requires a value');
  }
  return { value: argv[next], next: next + 1 };
}

export function defaultOptions(): GenOptions {
  return {
    json: false,
    quiet: false,
    verbose: false,
    noColor: false,
    archExplicit: false,
    noInspect: false,
    force: false,
    dryRun: false,
    pushNoIndex: false,
    maxDownloadMb: 500,
  };
}

export function parseArgs(argv: string[]): ParsedArgs {
  const options = defaultOptions();
  const positionals: string[] = [];
  let help = false;
  let version = false;
  let afterSeparator = false;

  for (let i = 0; i < argv.length; ) {
    const token = argv[i];
    if (afterSeparator) {
      positionals.push(token);
      i += 1;
      continue;
    }
    if (token === '--') {
      afterSeparator = true;
      i += 1;
      continue;
    }
    let flag = token;
    if (Object.prototype.hasOwnProperty.call(SHORT_FLAGS, token)) {
      flag = SHORT_FLAGS[token];
    } else if (token.startsWith('-') && !token.startsWith('--') && token !== '-') {
      usage('unknown option ' + token, 'short options are limited to -h, -v and -q');
    }
    if (!flag.startsWith('-')) {
      positionals.push(token);
      i += 1;
      continue;
    }
    const equals = flag.indexOf('=');
    const name = equals >= 0 ? flag.slice(0, equals) : flag;
    if (!Object.prototype.hasOwnProperty.call(VALUE_FLAGS, name)) {
      usage('unknown option ' + name, 'run "mup-gen help" for usage');
    }
    if (BOOLEAN_FLAGS.has(name)) {
      if (equals >= 0) usage('option ' + name + ' does not take a value');
      if (name === '--json') options.json = true;
      else if (name === '--quiet') options.quiet = true;
      else if (name === '--verbose') options.verbose = true;
      else if (name === '--no-color') options.noColor = true;
      else if (name === '--no-inspect') options.noInspect = true;
      else if (name === '--force') options.force = true;
      else if (name === '--dry-run') options.dryRun = true;
      else if (name === '--no-index') options.pushNoIndex = true;
      else if (name === '--help') help = true;
      else if (name === '--version') version = true;
      i += 1;
      continue;
    }
    const taken = takeValue(argv, i, name);
    const value = taken.value;
    i = taken.next;
    if (name === '--now') options.now = value;
    else if (name === '--tag') options.tag = value;
    else if (name === '--asset') options.assetPattern = value;
    else if (name === '--format') {
      if (value !== 'dmg' && value !== 'zip' && value !== 'tar' && value !== 'iso') {
        usage('invalid --format value "' + value + '"', 'expected dmg, zip, tar or iso');
      }
      options.format = value;
    } else if (name === '--arch') {
      if (value !== 'x86_64' && value !== 'arm64' && value !== 'universal') {
        usage('invalid --arch value "' + value + '"', 'expected x86_64, arm64 or universal');
      }
      options.arch = value as Arch;
      options.archExplicit = true;
    } else if (name === '--id') options.id = value;
    else if (name === '--out') options.out = value;
    else if (name === '--url') options.url = value;
    else if (name === '--sha256') options.sha256 = value;
    else if (name === '--archive') options.archive = value;
    else if (name === '--submit') options.submit = value;
    else if (name === '--push') options.push = value;
    else if (name === '--push-dir') options.pushDir = value;
    else if (name === '--push-branch') options.pushBranch = value;
    else if (name === '--bundle-id') options.bundleId = value;
    else if (name === '--bundle-name') options.bundleName = value;
    else if (name === '--max-download-mb') {
      if (!/^[1-9][0-9]*$/.test(value)) usage('invalid --max-download-mb value "' + value + '"');
      options.maxDownloadMb = Number(value);
    }
  }

  if (version) {
    return { mode: 'version', options, help, version };
  }

  let mode: ParsedArgs['mode'] = 'github';
  let input: string | undefined;
  if (positionals.length > 0) {
    const head = positionals[0];
    if (head === 'help') {
      mode = 'help';
      if (positionals.length > 1) usage('unexpected argument "' + positionals[1] + '" after help');
    } else if (head === 'version') {
      mode = 'version';
      if (positionals.length > 1) usage('unexpected argument "' + positionals[1] + '" after version');
    } else if (head === 'app' || head === 'github' || head === 'url') {
      mode = head;
      input = positionals[1];
      if (input === undefined) usage('missing input for ' + head + ' mode');
      if (positionals.length > 2) usage('unexpected argument "' + positionals[2] + '"');
    } else {
      mode = 'github';
      input = head;
      if (positionals.length > 1) usage('unexpected argument "' + positionals[1] + '"');
    }
  } else if (!help) {
    usage('missing input', 'run "mup-gen help" for usage');
  }

  if (help) return { mode, input, options, help, version };

  if (options.dryRun && options.submit === undefined && options.push === undefined) {
    usage('--dry-run requires --submit or --push', 'use --dry-run with --submit <repo-root> or --push <owner/repo> to preview without writing');
  }
  if (mode === 'app') {
    if (options.tag !== undefined) usage('--tag is only valid in github mode');
    if (options.assetPattern !== undefined) usage('--asset is only valid in github mode');
    if (options.format !== undefined && options.archive !== undefined && options.format !== 'zip') {
      usage('--format must be zip when --archive packs the bundle', 'omit --format to let the generator use zip');
    }
    if (options.noInspect) usage('--no-inspect is only valid in github mode');
    if (options.url === undefined) usage('app mode requires --url');
  }
  if (mode === 'github') {
    if (options.url !== undefined) usage('--url is only valid in app mode');
    if (options.sha256 !== undefined) usage('--sha256 is only valid in app mode');
    if (options.archive !== undefined) usage('--archive is only valid in app mode');
  }
  if (mode === 'url') {
    if (options.url !== undefined) usage('url mode takes the link as its argument; --url is only valid in app mode');
    if (options.tag !== undefined) usage('--tag is only valid in github mode');
    if (options.assetPattern !== undefined) usage('--asset is only valid in github mode');
    if (options.noInspect) usage('--no-inspect is only valid in github mode');
    if (options.archive !== undefined) usage('--archive is only valid in app mode');
  }
  if (options.out !== undefined && options.submit !== undefined) {
    usage('--out and --submit are mutually exclusive');
  }
  if (options.push !== undefined) {
    if (options.submit !== undefined) usage('--push and --submit are mutually exclusive');
    if (options.out !== undefined) usage('--push and --out are mutually exclusive');
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.push)) {
      usage('invalid --push value "' + options.push + '"', 'expected owner/repo, for example Melieahs/mup-personal');
    }
  } else {
    if (options.pushDir !== undefined) usage('--push-dir requires --push');
    if (options.pushBranch !== undefined) usage('--push-branch requires --push');
    if (options.pushNoIndex) usage('--no-index requires --push');
  }
  if (options.pushDir !== undefined && (options.pushDir.startsWith('/') || options.pushDir.split('/').includes('..'))) {
    usage('invalid --push-dir "' + options.pushDir + '"', 'expected a relative directory under the repository root');
  }
  if (options.pushBranch !== undefined && options.pushBranch.trim() === '') {
    usage('--push-branch requires a value');
  }
  if (options.assetPattern !== undefined) {
    try {
      new RegExp(options.assetPattern, 'i');
    } catch (err) {
      usage('invalid --asset regular expression: ' + (err as Error).message);
    }
  }
  if (options.id !== undefined && !ID_PATTERN.test(options.id)) {
    usage('invalid --id "' + options.id + '"', 'ids match ' + ID_PATTERN.source);
  }
  if (options.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(options.sha256)) {
    usage('invalid --sha256 value', 'expected 64 lowercase hex characters');
  }
  if (options.archive !== undefined && !options.archive.toLowerCase().endsWith('.zip')) {
    usage('--archive must name a .zip file');
  }
  if (options.bundleName !== undefined && !options.bundleName.toLowerCase().endsWith('.app')) {
    usage('--bundle-name must end with .app');
  }
  if (options.now !== undefined && Number.isNaN(Date.parse(options.now))) {
    usage('invalid --now timestamp "' + options.now + '"');
  }

  return { mode, input, options, help, version };
}
