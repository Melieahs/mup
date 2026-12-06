/**
 * Help output (requirements 5.2): overview lists only the P0 commands (repo
 * included, purge excluded); "mup help <command>" renders that command's usage
 * and option table. Unknown names are USAGE (2).
 */

import { EXIT, MupError } from '../../core/errors.js';
import type { CommandContext, CommandOutcome, CommandSpec } from '../types.js';

function optionLines(spec: CommandSpec): string[] {
  const lines: string[] = [];
  for (const option of spec.options) {
    const left = '  ' + (option.alias !== undefined ? '-' + option.alias + ', ' : '    ') + '--' + option.name;
    const suffix = option.value === 'required' ? ' <value>' : '';
    const padded = (left + suffix).padEnd(30);
    lines.push(padded + option.description);
  }
  return lines;
}

export function renderOverview(specs: Map<string, CommandSpec>): string[] {
  const lines: string[] = ['Usage: mup <command> [options]', '', 'Commands:'];
  for (const spec of specs.values()) {
    if (!spec.implemented) continue;
    lines.push('  ' + spec.name.padEnd(20) + spec.summary);
  }
  lines.push(
    '',
    'Global options:',
    '  -y, --yes            Assume yes for confirmation prompts',
    '      --dry-run        Show what would happen without changing the disk',
    '      --json           Emit exactly one JSON object on stdout',
    '  -v, --verbose        Verbose output',
    '  -q, --quiet          Suppress non-error output',
    '      --no-color       Disable colored output',
    '  -h, --help           Show this help',
    '      --version        Show the mup version',
    '',
    'Run "mup help <command>" for command details.',
  );
  return lines;
}

export function runHelp(ctx: CommandContext): CommandOutcome {
  if (ctx.args.positionals.length > 1) {
    throw new MupError(EXIT.USAGE, 'help 一次只接受一个命令名', {
      hint: 'run "mup help" for the command list',
    });
  }
  const target = ctx.args.positionals[0];
  if (target === undefined) {
    const lines = renderOverview(ctx.specs);
    return { data: { json: { commands: [...ctx.specs.values()].filter((s) => s.implemented).map((s) => s.name) }, lines }, exitCode: 0 };
  }
  const spec = ctx.specs.get(target);
  if (spec === undefined || !spec.implemented) {
    throw new MupError(EXIT.USAGE, '未知命令 "' + target + '"', {
      hint: 'run "mup help" for the command list',
    });
  }
  const lines = [spec.usage, '', spec.summary, ''];
  if (spec.help !== '') lines.push(spec.help);
  if (spec.options.length > 0) {
    lines.push('', 'Options:', ...optionLines(spec));
  }
  lines.push('', 'Global options: -y/--yes, --dry-run, --json, -v/--verbose, -q/--quiet, --no-color, -h/--help, --version');
  return { data: { json: { command: spec.name, usage: spec.usage, options: spec.options }, lines }, exitCode: 0 };
}
