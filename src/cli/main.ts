/**
 * CLI entry: parse -> platform gate -> dispatch -> render. All expected
 * failures are MupError; this is the only place that maps them to exit codes
 * and renders them (human three-part message or the --json envelope).
 */

import { EXIT, MupError, isMupError } from '../core/errors.js';
import { resolveRoot } from '../core/paths.js';
import { requireDarwin } from '../platform/proc.js';
import { parseArgv } from './parser.js';
import { REGISTRY } from './registry.js';
import { renderFailure, renderSuccess } from './output.js';
import { renderOverview, runHelp } from './commands/help.js';
import { runVersion } from './commands/version.js';
import type { CommandContext, ParsedArgs } from './types.js';

function makeContext(args: ParsedArgs, root: string): CommandContext {
  return {
    args,
    root,
    json: args.global.json,
    yes: args.global.yes,
    dryRun: args.global.dryRun,
    quiet: args.global.quiet,
    verbose: args.global.verbose,
    specs: REGISTRY,
  };
}

/**
 * B18/F8: create permission and filesystem failures are Node system errors
 * (errno + path). Convert them to a three-part MupError instead of letting the
 * raw stack trace escape: permission denied -> 5, other filesystem errors -> 1,
 * always naming the $MUP_ROOT path involved.
 */
const FS_ERROR_CODES = new Set([
  'ENOENT',
  'EACCES',
  'EPERM',
  'EROFS',
  'ENOSPC',
  'EMFILE',
  'ENFILE',
  'ENOTDIR',
  'EISDIR',
  'EEXIST',
  'ELOOP',
  'ENAMETOOLONG',
  'EIO',
  'EBUSY',
]);

function filesystemError(err: unknown): MupError | null {
  if (typeof err !== 'object' || err === null) return null;
  const raw = err as { code?: unknown; path?: unknown; syscall?: unknown };
  if (typeof raw.code !== 'string' || !FS_ERROR_CODES.has(raw.code)) return null;
  const target = typeof raw.path === 'string' ? raw.path : undefined;
  const syscall = typeof raw.syscall === 'string' ? raw.syscall : undefined;
  const permission = raw.code === 'EACCES' || raw.code === 'EPERM' || raw.code === 'EROFS';
  return new MupError(
    permission ? EXIT.CANCELLED : EXIT.RUNTIME,
    (permission ? 'permission denied' : 'filesystem error (' + raw.code + ')') + (target !== undefined ? ': ' + target : ''),
    {
      reason:
        (syscall !== undefined ? syscall + ' ' : '') +
        raw.code +
        (target !== undefined ? ' on ' + target : ''),
      hint: permission
        ? 'check the permissions of $MUP_ROOT (or HOME) and retry'
        : 'check that $MUP_ROOT points at a writable directory and retry',
    },
  );
}

/** Every failure that reaches the CLI ends up as one MupError (never a stack trace). */
function toMupError(err: unknown): MupError {
  if (isMupError(err)) return err;
  const fsError = filesystemError(err);
  if (fsError !== null) return fsError;
  const message = err instanceof Error ? err.message : String(err);
  return new MupError(EXIT.RUNTIME, message, {
    hint: 're-run with --json for the machine-readable error, or run "mup help"',
  });
}

function reportFailure(err: unknown, flags: { json: boolean; command: string }): number {
  const error = toMupError(err);
  renderFailure(error, flags);
  return error.code;
}

async function dispatch(parsed: ParsedArgs, root: string): Promise<number> {
  const flags = { json: parsed.global.json, quiet: parsed.global.quiet, command: parsed.command ?? '' };

  if (parsed.global.version) {
    const outcome = runVersion(makeContext(parsed, root));
    renderSuccess(outcome.data, flags);
    return outcome.exitCode;
  }

  if (parsed.global.help) {
    if (parsed.command === null || parsed.command === 'help') {
      const lines = renderOverview(REGISTRY);
      renderSuccess({ json: { commands: [...REGISTRY.values()].filter((s) => s.implemented).map((s) => s.name) }, lines }, flags);
      return EXIT.OK;
    }
    const helpArgs: ParsedArgs = { ...parsed, positionals: [parsed.command] };
    const outcome = runHelp(makeContext(helpArgs, root));
    renderSuccess(outcome.data, flags);
    return outcome.exitCode;
  }

  if (parsed.command === null) {
    throw new MupError(EXIT.USAGE, '缺少命令', {
      hint: 'run "mup help" to list commands',
    });
  }

  const spec = REGISTRY.get(parsed.command);
  if (spec === undefined) {
    throw new MupError(EXIT.USAGE, '未知命令 "' + parsed.command + '"', {
      hint: 'run "mup help" to list commands',
    });
  }
  if (!spec.implemented || spec.run === undefined) {
    throw new MupError(EXIT.UNSUPPORTED, parsed.command + ' 在 P0 未实现', {
      reason: spec.unsupportedReason,
      hint: 'run "mup help" to see the commands available in P0',
    });
  }

  const outcome = await spec.run(makeContext(parsed, root));
  renderSuccess(outcome.data, flags);
  return outcome.exitCode;
}

export async function main(argv: string[]): Promise<number> {
  process.on('SIGINT', () => {
    // core/lock registers an exit hook, so the lock file is removed here too;
    // 5 is the documented cancellation code (never 130).
    process.exit(EXIT.CANCELLED);
  });

  let parsed: ParsedArgs;
  try {
    parsed = parseArgv(argv, REGISTRY);
  } catch (err) {
    if (isMupError(err)) {
      renderFailure(err, { json: argv.includes('--json'), command: '' });
      return err.code;
    }
    throw err;
  }

  const flags = { json: parsed.global.json, command: parsed.command ?? '' };

  let root: string;
  try {
    root = resolveRoot();
  } catch (err) {
    return reportFailure(err, flags);
  }

  // Platform gate before any command (including version/help): a macOS release
  // refuses to run elsewhere. MUP_FORCE_PLATFORM makes this testable (B17).
  try {
    requireDarwin();
  } catch (err) {
    return reportFailure(err, flags);
  }

  try {
    return await dispatch(parsed, root);
  } catch (err) {
    return reportFailure(err, flags);
  }
}
