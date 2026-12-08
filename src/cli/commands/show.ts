/**
 * mup show (requirements 5.6): package details from the merged index, with
 * installed-record fallback for locally installed packages. Read-only.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Manifest } from '../../types.js';
import { EXIT, MupError } from '../../core/errors.js';
import { allowInsecureHttp, loadConfig } from '../../core/config.js';
import { expandTilde, homeDir, isUnder, rootPaths } from '../../core/paths.js';
import { getInstalled, loadState } from '../../core/state.js';
import { loadManifest } from '../../core/manifest.js';
import { readGlobalIndex, readRepoIndexes } from '../../repo/global-index.js';
import { readSourceIndex } from '../../repo/source-index.js';
import { isHttpsSource } from '../../repo/http-source.js';
import { ensureRemoteManifest } from '../../repo/lazy-manifest.js';
import { optionValue } from '../parser.js';
import type { CommandContext, CommandOutcome } from '../types.js';

interface IndexLookup {
  id: string;
  name: string;
  version: string;
  source: string;
  priority: number;
  manifestPath: string;
}

interface SourceLine {
  name: string;
  version: string;
  priority: number;
}

function lookupIndex(ctx: CommandContext, id: string, repoFilter: string | undefined): IndexLookup | null {
  const root = ctx.root;
  if (repoFilter !== undefined) {
    const config = loadConfig(root).config;
    const configured = config.repos.find((entry) => entry.name === repoFilter);
    if (configured === undefined) {
      throw new MupError(EXIT.NOT_FOUND, 'repository "' + repoFilter + '" not found', {
        hint: 'run "mup repo list" to see configured repositories',
      });
    }
    const repoDir = path.join(rootPaths(root).reposDir, repoFilter);
    if (!existsSync(path.join(repoDir, 'index.json'))) {
      throw new MupError(EXIT.NOT_FOUND, 'repository "' + repoFilter + '" has no synced index', {
        hint: 'run "mup update ' + repoFilter + '" first',
      });
    }
    const repoIndex = readSourceIndex(repoDir);
    const entry = repoIndex.packages.find((candidate) => candidate.id === id);
    if (entry === undefined) return null;
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      source: repoFilter,
      priority: typeof configured.priority === 'number' ? configured.priority : 100,
      manifestPath: path.posix.join('repos', repoFilter, 'manifests', entry.id + '.json'),
    };
  }
  const index = readGlobalIndex(root);
  if (index === null) return null;
  const entry = index.packages[id];
  if (entry === undefined) return null;
  return { ...entry };
}

/**
 * Compute the install target for display. Mirrors the install-time rules: the
 * directory must be inside $HOME, install.target must be a relative bundle
 * name, and the final path must stay under both. Anything else yields null
 * ("Install:" is omitted) instead of printing an unsafe path as if allowed.
 */
function installTarget(manifest: Manifest): string | null {
  const artifact = manifest.artifacts[0];
  if (artifact === undefined) return null;
  let dir: string;
  let home: string;
  try {
    home = homeDir();
    dir = path.resolve(expandTilde(artifact.install.dir));
  } catch {
    return null;
  }
  if (!isUnder(home, dir)) return null;
  const name = artifact.install.target ?? artifact.bundleName;
  if (name === undefined) return dir;
  if (path.isAbsolute(name)) return null;
  const normalized = path.normalize(name);
  if (normalized === '..' || normalized.startsWith('..' + path.sep)) return null;
  const target = path.join(dir, normalized);
  const withExt = target.endsWith('.app') ? target : target + '.app';
  if (!isUnder(home, withExt) || !isUnder(dir, withExt)) return null;
  return withExt;
}

export async function runShow(ctx: CommandContext): Promise<CommandOutcome> {
  const id = ctx.args.positionals[0];
  const root = ctx.root;
  const repoFilter = optionValue(ctx.args, 'repo');
  const entry = lookupIndex(ctx, id, repoFilter);
  const state = loadState(root);
  const record = getInstalled(state, id);

  if (entry === null && record === undefined) {
    throw new MupError(EXIT.NOT_FOUND, '"' + id + '" not found in the package index or installed packages', {
      hint: 'run "mup update" to refresh the index, or "mup search <keyword>" to find another name',
    });
  }

  let manifest: Manifest | null = null;
  let manifestPath = entry !== null
    ? path.join(root, entry.manifestPath)
    : record !== undefined
      ? path.join(rootPaths(root).reposDir, record.source, 'manifests', id + '.json')
      : '';
  if (manifestPath !== '' && !existsSync(manifestPath)) {
    const sourceName = entry !== null ? entry.source : record?.source;
    const configured = loadConfig(root).config.repos.find((repo) => repo.name === sourceName);
    if (configured !== undefined && isHttpsSource(configured.path)) {
      try {
        manifestPath = await ensureRemoteManifest(configured.path, id, manifestPath);
      } catch {
        /* keep the index-only view when the manifest cannot be fetched */
      }
    }
  }
  if (manifestPath !== '' && existsSync(manifestPath)) {
    try {
      manifest = loadManifest(manifestPath, {
        expectedId: id,
        home: homeDir(),
        allowInsecureArtifacts: true,
      });
    } catch {
      manifest = null;
    }
  }

  const sources: SourceLine[] = [];
  const repoIndexes = readRepoIndexes(root);
  const config = loadConfig(root).config;
  for (const [name, repoIndex] of repoIndexes) {
    const found = repoIndex.packages.find((candidate) => candidate.id === id);
    if (found === undefined) continue;
    const configured = config.repos.find((candidate) => candidate.name === name);
    sources.push({
      name,
      version: found.version,
      priority: typeof configured?.priority === 'number' ? configured.priority : 100,
    });
  }
  sources.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));

  // A pinned install shows the version that is actually installed, not the
  // newer one the index currently offers.
  const version =
    record?.requestedVersion !== undefined
      ? record.version
      : (manifest?.version ?? entry?.version ?? record?.version ?? '-');
  const name = manifest?.name ?? entry?.name ?? id;
  const artifact = manifest?.artifacts[0];
  const target = manifest !== null ? installTarget(manifest) : (record?.path ?? null);

  const lines: string[] = [];
  lines.push('Package: ' + id);
  lines.push('Version: ' + version);
  lines.push('Name: ' + name);
  if (manifest?.description !== undefined) lines.push('Description: ' + manifest.description);
  if (manifest?.homepage !== undefined) lines.push('Homepage: ' + manifest.homepage);
  const source = entry?.source ?? record?.source;
  if (source !== undefined) lines.push('Source: ' + source);
  if (entry !== null) lines.push('Priority: ' + String(entry.priority));
  if (sources.length > 0) lines.push('Sources: ' + sources.map((s) => s.name + ' (' + s.version + ')').join(', '));
  if (manifest?.license !== undefined) lines.push('License: ' + manifest.license);
  if (manifest?.vendor !== undefined) lines.push('Vendor: ' + manifest.vendor);
  if (target !== null) lines.push('Install: ' + target);
  if (artifact !== undefined) {
    lines.push('Scope: ' + artifact.install.scope);
    lines.push('Artifact: ' + artifact.format + ' ' + artifact.url);
    if (artifact.sha256 !== undefined) lines.push('SHA256: ' + artifact.sha256);
  }
  if (manifest?.update?.strategy !== undefined) lines.push('Update: ' + manifest.update.strategy);
  for (const unsupported of manifest?.unsupported ?? []) {
    lines.push('Unsupported: ' + unsupported.feature + ' (' + unsupported.reason + ')');
  }
  if (record?.signature !== undefined) {
    const signature = record.signature;
    lines.push(
      'Signature: codesign=' + signature.codesign + ' spctl=' + signature.spctl +
        (signature.teamId !== undefined ? ' team=' + signature.teamId : '') +
        ' (not enforced; P2)',
    );
  } else {
    lines.push('Signature: not checked (P2)');
  }
  lines.push('Installed: ' + (record !== undefined ? record.version + ' at ' + record.path : 'not installed'));
  if (record?.hold === true) {
    lines.push(
      'Pinned: at ' + (record.requestedVersion ?? record.version) + ' (run "mup unhold ' + id + '")',
    );
  }

  return {
    data: {
      json: {
        manifest,
        source: source ?? null,
        priority: entry?.priority ?? null,
        sources,
        installed: record ?? null,
      },
      lines,
    },
    exitCode: 0,
  };
}
