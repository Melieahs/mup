/**
 * mup repo add|list|remove (requirements 5.9).
 *
 * add accepts a local native source (absolute directory or file:// URL) or an
 * https:// URL. The source is registered first and then synced; a source that
 * cannot be fetched keeps its registration and reports a warning, so the user
 * can retry with mup update. --name overrides the deterministic name derived
 * from a URL. list is read-only.
 */

import { EXIT, MupError } from '../../core/errors.js';
import { loadConfig } from '../../core/config.js';
import { acquireLock } from '../../core/lock.js';
import { homeDir } from '../../core/paths.js';
import { mergeIndexes, readRepoIndexes, writeGlobalIndex } from '../../repo/global-index.js';
import { deriveRepoName } from '../../repo/http-source.js';
import { repoAdd, repoList, repoRemove } from '../../repo/manage.js';
import { deriveTapName, githubRepoRef, tapShorthand, tapUrl } from '../../repo/tap.js';
import { syncRepo } from '../../repo/sync.js';
import { optionValue } from '../parser.js';
import { hostArch, hostOsVersion } from '../env.js';
import type { CommandContext, CommandOutcome } from '../types.js';

function usage(message: string): MupError {
  return new MupError(EXIT.USAGE, message, { hint: 'run "mup help repo" for usage' });
}

function ensureNoExtra(positionals: string[], expected: number): void {
  if (positionals.length > expected) {
    throw new MupError(EXIT.USAGE, 'repo ' + positionals[0] + ' 不接受多余参数', {
      hint: 'run "mup help repo" for usage',
    });
  }
}

function parsePriority(ctx: CommandContext): number | undefined {
  const raw = optionValue(ctx.args, 'priority');
  if (raw === undefined) return undefined;
  if (!/^[0-9]+$/.test(raw)) {
    throw new MupError(EXIT.USAGE, '--priority 需要一个非负整数', { hint: 'default priority is 100' });
  }
  return Number(raw);
}

interface RepoAddRequest {
  name: string;
  path: string;
  priority?: number;
  kind: 'native' | 'tap';
  /** true when the name was derived from the URL (repo add <url>) */
  autoNamed: boolean;
}

function isUrlLike(value: string | undefined): boolean {
  return value !== undefined && value.includes('://');
}

/**
 * Parse every accepted spelling:
 *   repo add <name> <path>
 *   repo add <name> --path <path>
 *   repo add <url>
 *   repo add <url> --name <name>
 *   repo add --name <name> --path <path>
 * A value containing "://" is always treated as a URL, never as Tap shorthand.
 */
function parseRepoAdd(ctx: CommandContext): RepoAddRequest {
  const positionals = ctx.args.positionals;
  const first = positionals[1];
  const second = positionals[2];
  const nameOption = optionValue(ctx.args, 'name');
  const pathOption = optionValue(ctx.args, 'path');
  const priority = parsePriority(ctx);
  let name: string;
  let rawPath: string;
  let autoNamed = false;
  // owner/tap is a tap shorthand only when it is the sole positional source:
  // an explicit --path or a second positional is a filesystem path (2 if relative).
  let shorthandEligible = false;

  if (nameOption !== undefined) {
    if (second !== undefined) {
      throw usage('repo add 最多接受一个位置路径参数');
    }
    if (first !== undefined && pathOption !== undefined) {
      throw usage('repo add 同时给出了位置路径和 --path');
    }
    if (first !== undefined && !isUrlLike(first) && tapShorthand(first) === undefined) {
      throw usage('repo add 同时给出了名称参数和 --name');
    }
    const source = first ?? pathOption;
    if (source === undefined) {
      throw usage('repo add 需要 --path <dir> 或 https:// URL');
    }
    name = nameOption;
    rawPath = source;
    shorthandEligible = source === first && pathOption === undefined;
  } else if (first === undefined) {
    throw usage('repo add 需要 <name> <path> 或 <url>');
  } else if (second !== undefined) {
    if (pathOption !== undefined) throw usage('repo add 同时给出了位置路径和 --path');
    ensureNoExtra(positionals, 3);
    name = first;
    rawPath = second;
  } else if (pathOption !== undefined) {
    name = first;
    rawPath = pathOption;
  } else if (isUrlLike(first)) {
    rawPath = first;
    name = deriveRepoName(first);
    autoNamed = true;
    shorthandEligible = true;
  } else if (tapShorthand(first) !== undefined) {
    // owner/tap: a GitHub Cask tap, resolved to owner/homebrew-tap.
    rawPath = first;
    name = '';
    autoNamed = true;
    shorthandEligible = true;
  } else {
    throw usage('repo add 需要 --path <dir>、https:// URL 或 owner/tap');
  }

  // A Tap shorthand or a GitHub tap URL becomes a converted tap source; the
  // stored path is the canonical https://github.com/owner/homebrew-... URL.
  const shorthandRef = shorthandEligible ? tapShorthand(rawPath) : undefined;
  const tapRef = shorthandRef ?? githubRepoRef(rawPath);
  let kind: 'native' | 'tap' = 'native';
  if (tapRef !== undefined) {
    kind = 'tap';
    rawPath = shorthandRef !== undefined
      ? tapUrl(tapRef)
      : 'https://github.com/' + tapRef.owner + '/' + tapRef.repo;
    if (autoNamed || name === '') name = deriveTapName(tapRef, rawPath);
  }

  return { name, path: rawPath, priority, kind, autoNamed };
}

/** Rebuild $MUP_ROOT/index/index.json from every enabled native source. */
function refreshGlobalIndex(root: string): void {
  const indexes = readRepoIndexes(root);
  const { config } = loadConfig(root);
  const listed = repoList(root).repos;
  const candidates = config.repos
    .filter((repo) => repo.enabled !== false && (repo.kind === 'native' || repo.kind === 'tap'))
    .map((repo) => {
      const index = indexes.get(repo.name);
      if (index === undefined) return null;
      const meta = listed.find((item) => item.name === repo.name);
      return {
        name: repo.name,
        priority: repo.priority ?? 100,
        ...(meta?.lastSyncedAt != null ? { lastSyncedAt: meta.lastSyncedAt } : {}),
        entries: index.packages,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  writeGlobalIndex(root, mergeIndexes(candidates).packages);
}

async function runRepoAdd(ctx: CommandContext, root: string): Promise<CommandOutcome> {
  const request = parseRepoAdd(ctx);
  const lock = acquireLock('repo add', root);
  try {
    if (request.autoNamed) {
      const { config } = loadConfig(root);
      if (config.repos.some((repo) => repo.name === request.name)) {
        throw new MupError(EXIT.RUNTIME, 'repo "' + request.name + '" already exists', {
          hint: 'pass --name <name> to register ' + request.path + ' under a different name',
        });
      }
    }
    const entry = repoAdd(root, {
      name: request.name,
      path: request.path,
      priority: request.priority,
      kind: request.kind,
    });
    const lines = [
      'Added repository ' + entry.name + ' (' + entry.kind + ', priority ' + String(entry.priority ?? 100) + ').',
    ];
    const stderrLines: string[] = [];
    let indexed = 0;
    let synced: Awaited<ReturnType<typeof syncRepo>> | null = null;
    try {
      synced = await syncRepo(root, entry, {
        home: homeDir(),
        hostArch: hostArch(),
        osVersion: hostOsVersion(),
      });
      if (synced.meta.state === 'error') {
        stderrLines.push(
          'warning: repository "' + entry.name + '" could not be synced: ' + (synced.meta.error ?? 'unknown error'),
        );
        stderrLines.push('Run "mup update" to retry.');
      } else {
        indexed = synced.packages;
        stderrLines.push(
          'Indexed ' + String(indexed) + ' package(s) from this repository. Run "mup update" to refresh.',
        );
      }
    } catch (err) {
      stderrLines.push(
        'warning: repository "' + entry.name + '" could not be synced: ' + (err as Error).message,
      );
      stderrLines.push('Run "mup update" to retry.');
    }
    try {
      refreshGlobalIndex(root);
    } catch (err) {
      stderrLines.push('warning: could not rebuild the package index: ' + (err as Error).message);
    }
    return {
      data: { json: { repository: entry, indexed }, lines, stderrLines },
      exitCode: 0,
    };
  } finally {
    lock.release();
  }
}

function runRepoList(ctx: CommandContext, root: string): CommandOutcome {
  ensureNoExtra(ctx.args.positionals, 1);
  const { repos } = repoList(root);
  const lines: string[] = [];
  if (repos.length === 0) {
    lines.push('No repositories configured.');
  } else {
    // A54: every source shows its type (native directory, file:// or https).
    lines.push(
      'Name'.padEnd(20) + 'Type'.padEnd(10) + 'Priority'.padEnd(10) + 'State'.padEnd(10) + 'Last synced',
    );
    for (const repo of repos) {
      const type = repo.kind === 'tap'
        ? 'tap'
        : repo.path.startsWith('https://')
          ? 'https'
          : repo.path.startsWith('file://')
            ? 'file://'
            : repo.kind;
      lines.push(
        repo.name.padEnd(20) +
          type.padEnd(10) +
          String(repo.priority).padEnd(10) +
          repo.state.padEnd(10) +
          (repo.lastSyncedAt ?? 'never'),
      );
    }
  }
  return { data: { json: { repositories: repos }, lines }, exitCode: 0 };
}

function runRepoRemove(ctx: CommandContext, root: string): CommandOutcome {
  const name = ctx.args.positionals[1];
  if (name === undefined || name === '') {
    throw new MupError(EXIT.USAGE, 'repo remove 需要 <name>', { hint: 'run "mup help repo" for usage' });
  }
  ensureNoExtra(ctx.args.positionals, 2);
  const lock = acquireLock('repo remove', root);
  try {
    repoRemove(root, name);
  } finally {
    lock.release();
  }
  return {
    data: { json: { removed: name }, lines: ['Removed repository ' + name + '.'] },
    exitCode: 0,
  };
}

export async function runRepo(ctx: CommandContext): Promise<CommandOutcome> {
  const sub = ctx.args.positionals[0];
  const root = ctx.root;
  if (sub === undefined) {
    throw usage('repo 需要子命令（add / list / remove）');
  }
  if (sub === 'add') return runRepoAdd(ctx, root);
  if (sub === 'list') return runRepoList(ctx, root);
  if (sub === 'remove') return runRepoRemove(ctx, root);
  throw usage('repo 需要子命令（add / list / remove）');
}
