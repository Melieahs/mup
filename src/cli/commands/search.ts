/**
 * mup search (requirements 5.7): case-insensitive substring match on id, name
 * and description; multiple keywords are AND-ed. An absent index is an empty
 * result (0) with an update hint, never an error (A26), and read-only.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readGlobalIndex } from '../../repo/global-index.js';
import type { CommandContext, CommandOutcome } from '../types.js';

interface SearchResult {
  id: string;
  name: string;
  version: string;
  source: string;
}

function descriptionOf(root: string, manifestPath: string): string {
  const filePath = path.join(root, manifestPath);
  if (!existsSync(filePath)) return '';
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { description?: unknown };
    return typeof parsed.description === 'string' ? parsed.description : '';
  } catch {
    return '';
  }
}

export function runSearch(ctx: CommandContext): CommandOutcome {
  const root = ctx.root;
  const keywords = ctx.args.positionals.map((keyword) => keyword.toLowerCase());
  const index = readGlobalIndex(root);
  const lines: string[] = [];
  if (index === null) {
    lines.push('Package index is empty. Run "mup update" first.');
    return { data: { json: { keyword: ctx.args.positionals, results: [] }, lines }, exitCode: 0 };
  }
  const results: SearchResult[] = [];
  for (const entry of Object.values(index.packages).sort((a, b) => a.id.localeCompare(b.id))) {
    const haystack = (entry.id + ' ' + entry.name + ' ' + descriptionOf(root, entry.manifestPath)).toLowerCase();
    if (!keywords.every((keyword) => haystack.includes(keyword))) continue;
    results.push({ id: entry.id, name: entry.name, version: entry.version, source: entry.source });
  }
  if (results.length === 0) {
    lines.push('No packages found matching "' + ctx.args.positionals.join(' ') + '".');
  } else {
    for (const result of results) lines.push(result.id + ' - ' + result.name + ' (' + result.version + ')');
  }
  return {
    data: { json: { keyword: ctx.args.positionals, results }, lines },
    exitCode: 0,
  };
}
