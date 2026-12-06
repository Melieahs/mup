/**
 * Shared CLI-layer contracts: option definitions, parsed argv, and the value a
 * command hands back to main.ts. Kept separate from parser/registry so command
 * modules import only types (no cycles).
 */

import type { CommandData } from '../types.js';

export interface OptionDef {
  /** long name without dashes, e.g. "path" */
  name: string;
  /** single-letter alias without dash, e.g. "p" */
  alias?: string;
  /** "required" consumes a value, "none" is a boolean switch */
  value: 'none' | 'required';
  description: string;
}

export interface GlobalFlags {
  yes: boolean;
  dryRun: boolean;
  json: boolean;
  verbose: boolean;
  quiet: boolean;
  noColor: boolean;
  help: boolean;
  version: boolean;
}

export interface ParsedArgs {
  command: string | null;
  positionals: string[];
  /** command-scoped options by long name; boolean switches are true */
  options: Record<string, string | boolean>;
  global: GlobalFlags;
  /** original argv for diagnostics */
  argv: string[];
}

export interface CommandContext {
  args: ParsedArgs;
  root: string;
  json: boolean;
  yes: boolean;
  dryRun: boolean;
  quiet: boolean;
  verbose: boolean;
  /** registry snapshot for help rendering */
  specs: Map<string, CommandSpec>;
}

export interface CommandOutcome {
  data: CommandData;
  /** 0 success, 10 partial; failures throw MupError instead */
  exitCode: number;
}

export interface PositionalSpec {
  min: number;
  /** null = unlimited */
  max: number | null;
  /** human label used in "需要 ..." usage errors */
  label: string;
}

/**
 * One entry of the command registry. Unsupported-in-P0 commands are listed so
 * they fail with UNSUPPORTED (7) and a hint instead of "unknown command" (2).
 */
export interface CommandSpec {
  name: string;
  summary: string;
  usage: string;
  help: string;
  options: OptionDef[];
  positional: PositionalSpec | null;
  implemented: boolean;
  unsupportedReason?: string;
  run?: (ctx: CommandContext) => CommandOutcome | Promise<CommandOutcome>;
}
