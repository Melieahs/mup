/**
 * Zero-dependency argument parser.
 *
 * Two passes: locate the command while accepting the global flags anywhere
 * (A51: "mup -y install x" == "mup install x -y"), then parse the rest with the
 * command's own option whitelist. Unknown flags, missing values, missing or
 * excess positionals are USAGE (2); nothing is guessed.
 */

import { EXIT, MupError } from '../core/errors.js';
import type { CommandSpec, GlobalFlags, OptionDef, ParsedArgs } from './types.js';

function usage(message: string, hint = 'run "mup help" for usage'): MupError {
  return new MupError(EXIT.USAGE, message, { hint });
}

function defaultGlobals(): GlobalFlags {
  return {
    yes: false,
    dryRun: false,
    json: false,
    verbose: false,
    quiet: false,
    noColor: false,
    help: false,
    version: false,
  };
}

function applyGlobal(token: string, global: GlobalFlags): boolean {
  switch (token) {
    case '-y':
    case '--yes':
      global.yes = true;
      return true;
    case '--dry-run':
      global.dryRun = true;
      return true;
    case '--json':
      global.json = true;
      return true;
    case '-v':
    case '--verbose':
      global.verbose = true;
      return true;
    case '-q':
    case '--quiet':
      global.quiet = true;
      return true;
    case '--no-color':
      global.noColor = true;
      return true;
    case '-h':
    case '--help':
      global.help = true;
      return true;
    case '--version':
      global.version = true;
      return true;
    default:
      return false;
  }
}

interface OptionMatch {
  def: OptionDef;
  nextIndex: number;
  value?: string;
}

function matchLongOption(
  argv: string[],
  index: number,
  options: OptionDef[],
): OptionMatch {
  const token = argv[index];
  const eq = token.indexOf('=');
  const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
  const def = options.find((entry) => entry.name === name);
  if (def === undefined) {
    throw usage('未知选项 "--' + name + '"');
  }
  if (def.value === 'required') {
    if (eq >= 0) return { def, nextIndex: index + 1, value: token.slice(eq + 1) };
    const value = argv[index + 1];
    if (value === undefined) throw usage('选项 "--' + name + '" 需要值');
    return { def, nextIndex: index + 2, value };
  }
  if (eq >= 0) throw usage('选项 "--' + name + '" 不接受值');
  return { def, nextIndex: index + 1 };
}

function matchShortOption(
  argv: string[],
  index: number,
  options: OptionDef[],
): OptionMatch {
  const token = argv[index];
  const cluster = token.slice(1);
  for (let offset = 0; offset < cluster.length; offset += 1) {
    const letter = cluster[offset];
    const def = options.find((entry) => entry.alias === letter);
    if (def === undefined) throw usage('未知选项 "-' + letter + '"');
    if (def.value === 'required') {
      const rest = cluster.slice(offset + 1);
      if (rest !== '') return { def, nextIndex: index + 1, value: rest };
      const value = argv[index + 1];
      if (value === undefined) throw usage('选项 "-' + letter + '" 需要值');
      return { def, nextIndex: index + 2, value };
    }
    // boolean alias: continue with the remaining letters
  }
  return { def: { name: token, value: 'none', description: '' }, nextIndex: index + 1 };
}

/** Parse argv against the registry; throws MupError(2) on any usage problem. */
export function parseArgv(argv: string[], specs: Map<string, CommandSpec>): ParsedArgs {
  const global = defaultGlobals();
  const positionals: string[] = [];
  const options: Record<string, string | boolean> = {};
  let command: string | null = null;
  let index = 0;

  for (; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--') {
      index += 1;
      break;
    }
    if (applyGlobal(token, global)) continue;
    if (token.startsWith('-') && token !== '-') throw usage('未知选项 "' + token + '"');
    command = token;
    index += 1;
    break;
  }
  if (command === null) {
    for (; index < argv.length; index += 1) positionals.push(argv[index]);
    return { command: null, positionals, options, global, argv };
  }

  const spec = specs.get(command);
  if (spec === undefined) {
    throw usage('未知命令 "' + command + '"', 'run "mup help" to list commands');
  }

  let afterDashDash = false;
  for (; index < argv.length; index += 1) {
    const token = argv[index];
    if (afterDashDash) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      afterDashDash = true;
      continue;
    }
    if (applyGlobal(token, global)) continue;
    if (token.startsWith('--')) {
      const match = matchLongOption(argv, index, spec.options);
      if (match.value !== undefined) options[match.def.name] = match.value;
      else options[match.def.name] = true;
      index = match.nextIndex - 1;
      continue;
    }
    if (token.startsWith('-') && token !== '-') {
      const match = matchShortOption(argv, index, spec.options);
      if (match.def.value === 'required') {
        const def = match.def;
        if (def.name === token) {
          // boolean cluster: mark each matched option
          for (const letter of token.slice(1)) {
            const found = spec.options.find((entry) => entry.alias === letter);
            if (found !== undefined) options[found.name] = true;
          }
        } else if (match.value !== undefined) {
          options[def.name] = match.value;
        }
      }
      index = match.nextIndex - 1;
      continue;
    }
    positionals.push(token);
  }

  if (global.help) return { command, positionals, options, global, argv };

  const positional = spec.positional;
  if (positional !== null) {
    if (positionals.length < positional.min) {
      throw usage(spec.name + ' 需要 ' + positional.label);
    }
    if (positional.max !== null && positionals.length > positional.max) {
      throw usage(spec.name + ' 最多接受 ' + positional.max + ' 个参数');
    }
  }
  return { command, positionals, options, global, argv };
}

/** Read a required command option (throws usage when absent/empty). */
export function optionValue(args: ParsedArgs, name: string): string | undefined {
  const value = args.options[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') {
    throw usage('选项 "--' + name + '" 需要一个非空值');
  }
  return value;
}

/** Read a boolean command option. */
export function hasOption(args: ParsedArgs, name: string): boolean {
  return args.options[name] === true;
}
