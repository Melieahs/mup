/**
 * mup install (requirements 5.4).
 *
 * Order: index lookup -> already-installed checks -> manifest V1-V12 ->
 * target/artifact checks -> confirmation -> lock -> engine install. Every
 * failure is collected per package so batch installs report partial success
 * with exit 10; a fully failed batch exits with the first package's code.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Artifact, Manifest } from '../../types.js';
import { EXIT, MupError, isMupError } from '../../core/errors.js';
import { allowInsecureHttp, loadConfig } from '../../core/config.js';
import { expandTilde, homeDir, isUnder, rootPaths } from '../../core/paths.js';
import { getInstalled, loadState, saveState, setInstalled } from '../../core/state.js';
import { loadManifest } from '../../core/manifest.js';
import { acquireLock } from '../../core/lock.js';
import { parsePackageSpec } from '../../core/package-spec.js';
import { compareVersions, sortByVersionDesc } from '../../core/version.js';
import { installPackage } from '../../platform/install.js';
import { registerApplication } from '../../platform/register.js';
import { readGlobalIndex } from '../../repo/global-index.js';
import { readSourceIndex, repoSourcePath } from '../../repo/source-index.js';
import { isHttpsSource } from '../../repo/http-source.js';
import { ensureRemoteManifest } from '../../repo/lazy-manifest.js';
import {
  archiveBaseFor,
  archiveCacheFor,
  archivedVersions,
  ensureArchivedManifest,
  loadArchiveIndex,
} from '../../repo/archive.js';
import type { ArchiveIndex } from '../../repo/archive.js';
import { hostArch, hostOsVersion } from '../env.js';
import { confirmAction } from '../confirm.js';
import { createProgressReporter } from '../progress.js';
import { hasOption, optionValue } from '../parser.js';
import type { CommandContext, CommandOutcome } from '../types.js';

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function isPlainHttpUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'http:';
  } catch {
    return false;
  }
}

export interface Candidate {
  id: string;
  name: string;
  version: string;
  source: string;
  priority: number;
  manifestPath: string;
}

export interface FailedPackage {
  id: string;
  code: number;
  message: string;
  reason?: string;
  hint?: string;
}

export function fail(id: string, code: number, message: string, hint?: string, reason?: string): FailedPackage {
  const item: FailedPackage = { id, code, message };
  if (reason !== undefined) item.reason = reason;
  if (hint !== undefined) item.hint = hint;
  return item;
}

export function loadCandidates(ctx: CommandContext, repoFilter: string | undefined): Map<string, Candidate> {
  const root = ctx.root;
  const candidates = new Map<string, Candidate>();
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
    for (const entry of repoIndex.packages) {
      candidates.set(entry.id, {
        id: entry.id,
        name: entry.name,
        version: entry.version,
        source: repoFilter,
        priority: typeof configured.priority === 'number' ? configured.priority : 100,
        manifestPath: path.posix.join('repos', repoFilter, 'manifests', entry.id + '.json'),
      });
    }
    return candidates;
  }
  const index = readGlobalIndex(root);
  if (index === null) return candidates;
  for (const [id, entry] of Object.entries(index.packages)) {
    candidates.set(id, {
      id,
      name: entry.name,
      version: entry.version,
      source: entry.source,
      priority: entry.priority,
      manifestPath: entry.manifestPath,
    });
  }
  return candidates;
}

export function sourceRootFor(ctx: CommandContext, source: string): string {
  const config = loadConfig(ctx.root).config;
  const configured = config.repos.find((entry) => entry.name === source);
  if (configured !== undefined) {
    try {
      return repoSourcePath(configured.path);
    } catch {
      /* fall through to the synced copy */
    }
  }
  return path.join(rootPaths(ctx.root).reposDir, source);
}

export function translateManifestError(error: MupError, id: string): MupError {
  // Map by the structured rule/code attached in core/manifest.ts, never by
  // substring-matching the message (a package name or path could contain
  // "V8"). V8 "system-scope" and V5 "http-artifact" are unsupported (7);
  // every other issue keeps the core exit code (1).
  const tagged = error as { rule?: string; issues?: Array<{ rule?: string; code?: string }> };
  const issues = tagged.issues ?? [];
  if (issues.some((issue) => issue.rule === 'V8' && issue.code === 'system-scope')) {
    return new MupError(EXIT.UNSUPPORTED, 'system scope is not supported in P0 for ' + id, {
      reason: error.message,
      hint: 'use an artifact whose install.scope is "user"',
    });
  }
  if (issues.some((issue) => issue.rule === 'V5' && issue.code === 'http-artifact')) {
    return new MupError(EXIT.UNSUPPORTED, 'refusing insecure http artifact for ' + id, {
      reason: error.message,
      hint: 'the manifest must use an https or file:// artifact URL',
    });
  }
  return error;
}

export function selectArtifact(manifest: Manifest, id: string): Artifact {
  const artifact = manifest.artifacts[0];
  if (artifact === undefined) {
    throw new MupError(EXIT.RUNTIME, 'invalid manifest ' + id + ': no artifacts');
  }
  if (artifact.type === 'pkg') {
    throw new MupError(EXIT.UNSUPPORTED, 'pkg artifacts are not supported in P0: ' + id, {
      hint: 'use a dmg or zip app artifact',
    });
  }
  if (artifact.format !== 'dmg' && artifact.format !== 'zip' && artifact.format !== 'tar' && artifact.format !== 'iso') {
    throw new MupError(EXIT.UNSUPPORTED, artifact.format + ' artifacts are not supported: ' + id, {
      hint: 'use a dmg, zip, tar or iso app artifact',
    });
  }
  return artifact;
}

export function targetPaths(artifact: Artifact, id: string, home: string): { targetDir: string; targetPath: string } {
  if (artifact.bundleName === undefined || artifact.bundleName === '') {
    throw new MupError(EXIT.RUNTIME, 'invalid manifest ' + id + ': artifact has no bundleName');
  }
  const targetDir = path.resolve(expandTilde(artifact.install.dir));
  // V8 checks install.dir; repeat it here so a caller that skipped manifest
  // validation (or a hand-edited manifest) can never install outside $HOME.
  if (!isUnder(home, targetDir)) {
    throw new MupError(EXIT.RUNTIME, 'invalid manifest ' + id + ': install.dir must stay inside $HOME: ' + artifact.install.dir, {
      reason: 'the install directory ' + targetDir + ' is outside ' + home,
      hint: 'use an install.dir under $HOME (P0 only supports user scope)',
    });
  }
  const rawName = artifact.install.target ?? artifact.bundleName;
  // install.target is a bundle name relative to install.dir. An absolute
  // target would let a manifest write anywhere on disk, so it is rejected
  // instead of being used as-is.
  if (path.isAbsolute(rawName)) {
    throw new MupError(EXIT.RUNTIME, 'invalid manifest ' + id + ': install.target must be relative to install.dir: ' + rawName, {
      reason: 'absolute install.target values are not allowed',
    });
  }
  const normalized = path.normalize(rawName);
  if (normalized === '..' || normalized.startsWith('..' + path.sep)) {
    throw new MupError(EXIT.RUNTIME, 'invalid manifest ' + id + ': install.target escapes install.dir: ' + rawName, {
      reason: 'install.target must not contain ".." path segments',
    });
  }
  let targetPath = path.join(targetDir, normalized);
  if (!targetPath.endsWith('.app')) targetPath += '.app';
  if (!isUnder(home, targetPath) || !isUnder(targetDir, targetPath)) {
    throw new MupError(EXIT.RUNTIME, 'refusing to install to unsafe target path: ' + targetPath, {
      reason: 'the target must be an absolute .app path inside $HOME and install.dir',
    });
  }
  return { targetDir, targetPath };
}

export type ManifestPathResolution =
  | { ok: true; manifestPath: string; archived: boolean }
  | { ok: false; failure: FailedPackage };

export function versionNotAvailable(
  id: string,
  requested: string,
  sourceName: string,
  available: string[],
): FailedPackage {
  const list = available.length > 0 ? available.join(', ') : 'no versions';
  const suggested = available[0];
  return fail(
    id,
    EXIT.NOT_FOUND,
    'package "' + id + '" version ' + requested + ' is not available; source "' + sourceName + '" has ' + list,
    'install without @version for the current version' +
      (suggested !== undefined ? ', or run "mup upgrade ' + id + '@' + suggested + '" to pin an available version' : ''),
  );
}

function versionsToOffer(current: string, archived: string[]): string[] {
  return sortByVersionDesc([...new Set([current, ...archived])], (version) => version).slice(0, 10);
}

/**
 * Resolve the manifest for one candidate at the requested version.
 *
 * No requested version (or the current one) uses the synced/remote manifest
 * exactly as before. An older version comes from the source's sibling
 * archive, cached under repos/<name>/; a source without "/source" only has
 * the current version and the caller warns about it.
 */
export async function resolveManifestPath(
  ctx: CommandContext,
  candidate: Candidate,
  requestedVersion: string | undefined,
  stderrLines: string[],
  opts: { timeoutMs?: number } = {},
): Promise<ManifestPathResolution> {
  const root = ctx.root;
  const id = candidate.id;
  const currentPath = path.join(root, candidate.manifestPath);
  if (requestedVersion === undefined || compareVersions(requestedVersion, candidate.version) === 0) {
    if (existsSync(currentPath)) return { ok: true, manifestPath: currentPath, archived: false };
    const configured = loadConfig(root).config.repos.find((repo) => repo.name === candidate.source);
    if (configured !== undefined && isHttpsSource(configured.path)) {
      try {
        const manifestPath = await ensureRemoteManifest(configured.path, id, currentPath);
        return { ok: true, manifestPath, archived: false };
      } catch (err) {
        return {
          ok: false,
          failure: fail(id, isMupError(err) ? err.code : EXIT.VERIFY, err instanceof Error ? err.message : String(err)),
        };
      }
    }
    return {
      ok: false,
      failure: fail(id, EXIT.NOT_FOUND, 'manifest for "' + id + '" is missing: ' + currentPath),
    };
  }

  const configured = loadConfig(root).config.repos.find((repo) => repo.name === candidate.source);
  const cache = archiveCacheFor(root, candidate.source);
  let archive: ArchiveIndex | null = null;
  if (configured !== undefined) {
    try {
      archive = await loadArchiveIndex(configured.path, cache.indexFile, opts);
    } catch (err) {
      return {
        ok: false,
        failure: fail(id, isMupError(err) ? err.code : EXIT.VERIFY, err instanceof Error ? err.message : String(err)),
      };
    }
  }
  const archived = archivedVersions(archive, id);
  const match = archived.find((version) => compareVersions(version, requestedVersion) === 0);
  if (match === undefined) {
    if (configured === undefined || archiveBaseFor(configured.path) === null) {
      stderrLines.push(
        'warning: source "' +
          candidate.source +
          '" has no version archive; only the current version ' +
          candidate.version +
          ' can be installed',
      );
    }
    return {
      ok: false,
      failure: versionNotAvailable(id, requestedVersion, candidate.source, versionsToOffer(candidate.version, archived)),
    };
  }
  if (configured === undefined) {
    return { ok: false, failure: versionNotAvailable(id, requestedVersion, candidate.source, versionsToOffer(candidate.version, archived)) };
  }
  try {
    const manifestPath = await ensureArchivedManifest(
      configured.path,
      id,
      match,
      cache.manifestFile(id, match),
      opts,
    );
    return { ok: true, manifestPath, archived: true };
  } catch (err) {
    return {
      ok: false,
      failure: fail(id, isMupError(err) ? err.code : EXIT.VERIFY, err instanceof Error ? err.message : String(err)),
    };
  }
}

export async function runInstall(ctx: CommandContext): Promise<CommandOutcome> {
  if (hasOption(ctx.args, 'force')) {
    throw new MupError(EXIT.UNSUPPORTED, 'install --force is not supported in P0', {
      hint: 'remove the package first: mup remove <pkg>',
    });
  }
  const repoFilter = optionValue(ctx.args, 'repo');
  const specs = ctx.args.positionals.map((raw) => parsePackageSpec(raw));

  const root = ctx.root;
  const config = loadConfig(root).config;
  const configAllowHttp = allowInsecureHttp(config);
  const candidates = loadCandidates(ctx, repoFilter);
  let state = loadState(root);
  const arch = hostArch();
  const osVersion = hostOsVersion();
  const home = homeDir();

  const installed: string[] = [];
  const alreadyInstalled: string[] = [];
  const failed: FailedPackage[] = [];
  const lines: string[] = [];
  const stderrLines: string[] = [];
  const plans: Array<{
    id: string;
    version: string;
    targetDir: string;
    targetPath: string;
    manifest: Manifest;
    artifact: Artifact;
    requestedVersion?: string;
  }> = [];

  for (const spec of specs) {
    const id = spec.id;
    const candidate = candidates.get(id);
    if (candidate === undefined) {
      failed.push(
        fail(
          id,
          EXIT.NOT_FOUND,
          'package "' + id + '" not found',
          'run "mup search ' + id + '" to find the package id',
        ),
      );
      continue;
    }
    const record = getInstalled(state, id);
    if (record !== undefined && spec.version !== undefined && compareVersions(record.version, spec.version) === 0) {
      // Already at the requested version: record the pin without reinstalling.
      const pinned = { ...record, hold: true, requestedVersion: spec.version };
      state = setInstalled(state, id, pinned);
      saveState(state, root);
      alreadyInstalled.push(id);
      lines.push(id + ' ' + record.version + ' 已安装，已 pin 到 ' + spec.version + '（mup unhold ' + id + ' 取消）');
      continue;
    }
    if (record !== undefined && spec.version === undefined && record.version === candidate.version) {
      alreadyInstalled.push(id);
      lines.push(id + ' ' + record.version + ' 已安装，使用 --force 重装（P0 不提供 --force）');
      continue;
    }
    if (record !== undefined) {
      failed.push(
        fail(
          id,
          EXIT.RUNTIME,
          '"' + id + '" is already installed with version ' + record.version + '; run "mup remove ' + id + '" first',
        ),
      );
      continue;
    }

    const resolution = await resolveManifestPath(ctx, candidate, spec.version, stderrLines);
    if (!resolution.ok) {
      failed.push(resolution.failure);
      continue;
    }
    const manifestPath = resolution.manifestPath;
    let manifest: Manifest;
    try {
      manifest = loadManifest(manifestPath, {
        expectedId: id,
        sourceRoot: sourceRootFor(ctx, candidate.source),
        home,
        hostArch: arch,
        osVersion,
        phase: 'install',
        allowInsecureArtifacts: true,
      });
    } catch (err) {
      if (isMupError(err)) {
        const translated = translateManifestError(err, id);
        failed.push(fail(id, translated.code, translated.message, translated.hint, translated.reason));
      } else {
        failed.push(fail(id, EXIT.RUNTIME, (err as Error).message));
      }
      continue;
    }
    if (spec.version !== undefined && compareVersions(manifest.version, spec.version) !== 0) {
      const kind = resolution.archived ? 'archive manifest' : 'manifest';
      failed.push(
        fail(
          id,
          EXIT.RUNTIME,
          'invalid ' + kind + ' for ' + id + ': requested version ' + spec.version + ' but the manifest has ' + manifest.version,
        ),
      );
      continue;
    }

    let artifact: Artifact;
    let targetDir: string;
    let targetPath: string;
    try {
      artifact = selectArtifact(manifest, id);
      ({ targetDir, targetPath } = targetPaths(artifact, id, home));
    } catch (err) {
      if (isMupError(err)) failed.push(fail(id, err.code, err.message));
      else failed.push(fail(id, EXIT.RUNTIME, (err as Error).message));
      continue;
    }
    plans.push({
      id,
      version: manifest.version,
      targetDir,
      targetPath,
      manifest,
      artifact,
      ...(spec.version !== undefined ? { requestedVersion: spec.version } : {}),
    });
  }

  if (plans.length === 0) {
    for (const item of failed) {
      stderrLines.push('error: ' + item.message);
      if (item.hint !== undefined) stderrLines.push('  hint: ' + item.hint);
    }
    return {
      data: { json: { installed, alreadyInstalled, failed }, lines, stderrLines },
      exitCode: failed.length > 0 ? failed[0].code : 0,
    };
  }

  if (ctx.dryRun) {
    for (const plan of plans) {
      lines.push('Would install ' + plan.id + ' (' + plan.version + ') to ' + plan.targetPath);
    }
    for (const plan of plans) {
      if (isPlainHttpUrl(plan.artifact.url)) {
        stderrLines.push('note: ' + plan.id + ' would be downloaded over plain HTTP: ' + plan.artifact.url);
      }
    }
    lines.push('Dry run: nothing was changed.');
    return {
      data: {
        json: {
          installed,
          alreadyInstalled,
          failed,
          dryRun: true,
          plan: plans.map((plan) => ({ id: plan.id, version: plan.version, targetPath: plan.targetPath })),
        },
        lines,
        stderrLines,
      },
      exitCode: failed.length > 0 ? failed[0].code : 0,
    };
  }

  const insecurePlans = plans.filter((plan) => isPlainHttpUrl(plan.artifact.url));
  let prompt =
    'The following packages will be installed: ' + plans.map((p) => p.id + ' (' + p.version + ')').join(', ');
  if (insecurePlans.length > 0) {
    prompt +=
      '\nNote: these artifacts are downloaded over plain HTTP (sha256 is still verified):\n' +
      insecurePlans.map((plan) => '  ' + plan.id + ' ' + plan.artifact.url).join('\n');
  }
  const proceed = confirmAction({
    yes: ctx.yes,
    json: ctx.json,
    question: prompt,
    defaultYes: true,
  });
  if (!proceed) {
    throw new MupError(EXIT.CANCELLED, 'Aborted.', {
      hint: 'pass -y to assume yes',
    });
  }
  // Yes at the prompt (or -y/--json) is the opt-in for plain HTTP artifacts.
  const allowHttpNow = configAllowHttp || insecurePlans.length > 0;
  for (const plan of insecurePlans) {
    stderrLines.push(
      'warning: ' +
        plan.id +
        ' downloads over plain HTTP (' +
        (configAllowHttp ? 'allowed by config security.allowInsecureHttp' : 'confirmed at install time') +
        '); integrity is still checked against the manifest sha256',
    );
  }

  const lock = acquireLock('install', root);
  try {
    for (const plan of plans) {
      const progress = createProgressReporter({
        id: plan.id,
        enabled: Boolean(process.stderr.isTTY) && !ctx.json && !ctx.quiet,
        stream: process.stderr,
      });
      lines.push('Setting up ' + plan.id + ' (' + plan.version + ')...');
      try {
        const outcome = await installPackage({
          id: plan.id,
          version: plan.version,
          source: candidates.get(plan.id)?.source ?? 'unknown',
          manifest: plan.manifest,
          artifact: plan.artifact,
          artifactIndex: 0,
          targetDir: plan.targetDir,
          targetPath: plan.targetPath,
          home,
          root,
          force: false,
          ...(plan.requestedVersion !== undefined
            ? { hold: true, requestedVersion: plan.requestedVersion }
            : {}),
          allowInsecureHttp: allowHttpNow,
          onProgress: (event) => progress.event(event),
        });
        progress.finish();
        installed.push(plan.id);
        const registration = registerApplication(outcome.path);
        if (!registration.registered) {
          stderrLines.push(
            'warning: could not register ' +
              plan.id +
              ' with Launch Services; open ' +
              shellQuote(outcome.path) +
              ' once to refresh',
          );
        }
        for (const warning of outcome.warnings) stderrLines.push('warning: ' + warning);
      } catch (err) {
        progress.finish();
        if (isMupError(err)) failed.push(fail(plan.id, err.code, err.message, err.hint, err.reason));
        else failed.push(fail(plan.id, EXIT.RUNTIME, (err as Error).message));
      }
    }
  } finally {
    lock.release();
  }

  lines.push(installed.length + ' installed, 0 upgraded, 0 removed.');
  for (const item of failed) {
    stderrLines.push('error: ' + item.message);
    if (item.reason !== undefined) stderrLines.push('  reason: ' + item.reason);
    if (item.hint !== undefined) stderrLines.push('  hint: ' + item.hint);
  }
  let exitCode = 0;
  if (failed.length > 0) exitCode = installed.length > 0 ? EXIT.PARTIAL : failed[0].code;
  return {
    data: { json: { installed, alreadyInstalled, failed }, lines, stderrLines },
    exitCode,
  };
}
