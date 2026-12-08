import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Artifact, InstalledRecord, Manifest, SignatureInfo } from '../types.js';
import { EXIT, MupError } from '../core/errors.js';
import { assertValidId } from '../core/id.js';
import { resolveRoot, rootPaths, isUnder, isUnsafePath } from '../core/paths.js';
import { assertSafeVersion } from '../core/version.js';
import { loadState, saveState, setInstalled, getInstalled, removeInstalled } from '../core/state.js';
import { loadConfig, installDirOf } from '../core/config.js';
import { acquireArtifact, verifySha256 } from './download.js';
import { unpackArtifact } from './unpack.js';
import { readBundleInfo, checkSignature } from './bundle.js';
import { appIsRunning } from './proc.js';
import { copyApp, ensureDir, isWritable, pathExists, rmRf } from './fsx.js';

const SUPPORTED_FORMATS = ['zip', 'dmg', 'tar', 'iso'] as const;

export interface InstallPlanSummary {
  id: string;
  version: string;
  source: string;
  format: Artifact['format'];
  url: string;
  sha256?: string;
  targetDir: string;
  targetPath: string;
  cacheFile: string;
  stateFile: string;
}

export type InstallProgress =
  | { phase: 'download'; received: number; total?: number }
  | { phase: 'verify' }
  | { phase: 'unpack' }
  | { phase: 'copy' }
  | { phase: 'signature' };

export interface InstallRequest {
  id: string;
  version: string;
  /** repo name recorded in installed.json */
  source: string;
  manifest: Manifest;
  artifact: Artifact;
  artifactIndex: number;
  /** absolute install.dir */
  targetDir: string;
  /** absolute final bundle path under targetDir, ending in .app */
  targetPath: string;
  /**
   * $HOME of the invoking user. When provided, targetDir and targetPath must
   * stay inside it (the same rule manifest V8 and config install.dir use);
   * callers that own their own sandbox may omit it.
   */
  home?: string;
  root?: string;
  dryRun?: boolean;
  /** overwrite an existing target and suppress the unsigned warning */
  force?: boolean;
  /** Record the install as a pin (hold) in installed.json. */
  hold?: boolean;
  /** Version the pin was requested with, recorded next to hold. */
  requestedVersion?: string;
  /** Allow a plain http artifact (config security.allowInsecureHttp). */
  allowInsecureHttp?: boolean;
  /** Progress sink: bytes while downloading, stage changes while installing. */
  onProgress?: (event: InstallProgress) => void;
}

export interface InstallOutcome {
  id: string;
  version: string;
  path: string;
  bundleId?: string;
  sha256?: string;
  signature?: SignatureInfo;
  warnings: string[];
  dryRun: boolean;
  actions: string[];
  plan: InstallPlanSummary;
}

function cacheFileName(id: string, version: string, format: Artifact['format']): string {
  const ext =
    format === 'dmg' ? 'dmg' : format === 'tar' ? 'tar' : format === 'iso' ? 'iso' : 'zip';
  return id + '-' + version + '.' + ext;
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * When a forced replace cannot put the previous bundle back, say where it is:
 * the old .app is displaced inside targetDir and must not disappear silently.
 */
function withRestoreNote(err: unknown, keptAt: string | null): unknown {
  if (keptAt === null) return err;
  const note = '; the previous bundle is kept at ' + keptAt;
  if (err instanceof MupError) {
    return new MupError(err.code, err.message + note, { reason: err.reason, hint: err.hint });
  }
  if (err instanceof Error) return new MupError(EXIT.RUNTIME, err.message + note);
  return new MupError(EXIT.RUNTIME, String(err) + note);
}

function assertSupported(artifact: Artifact, id: string, allowInsecureHttp = false): void {
  if (artifact.type === 'pkg' || artifact.format === 'pkg') {
    throw new MupError(EXIT.UNSUPPORTED, 'pkg install is not supported yet', {
      reason: id + ' publishes a pkg artifact; P0 installs app artifacts (zip/dmg/tar)',
    });
  }
  if (!(SUPPORTED_FORMATS as readonly string[]).includes(artifact.format)) {
    throw new MupError(EXIT.UNSUPPORTED, 'unsupported artifact format: ' + artifact.format, {
      reason: 'P0 installs zip, dmg and tar artifacts only',
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(artifact.url);
  } catch {
    throw new MupError(EXIT.VERIFY, 'invalid artifact URL for ' + id + ': ' + artifact.url);
  }
  if (parsed.protocol === 'http:') {
    if (!allowInsecureHttp) {
      throw new MupError(EXIT.UNSUPPORTED, 'refusing insecure http artifact for ' + id, {
        reason: 'plain http artifacts are disabled; set security.allowInsecureHttp in config.json for a trusted local source',
      });
    }
  }
}

/**
 * Install one package: stage artifact -> verify sha256 -> unpack -> copy into
 * install.dir -> record metadata -> clean temporary files.
 *
 * dryRun performs no filesystem writes at all and returns the planned actions
 * so the CLI can print them (requirements 5.4 step 8 / A17).
 */
export async function installPackage(req: InstallRequest): Promise<InstallOutcome> {
  // id and version become file names (cache file, target bundle); reject a
  // forged CFBundleVersion or index entry before touching anything.
  assertValidId(req.id, 'install target');
  assertSafeVersion(req.version, 'install of ' + req.id);
  const root = resolveRoot(req.root);
  const paths = rootPaths(root);
  assertSupported(req.artifact, req.id, req.allowInsecureHttp === true);
  if (!path.isAbsolute(req.targetDir)) {
    throw new MupError(EXIT.RUNTIME, 'install.dir must be absolute: ' + req.targetDir);
  }
  if (
    !path.isAbsolute(req.targetPath) ||
    !req.targetPath.endsWith('.app') ||
    !isUnder(req.targetDir, req.targetPath) ||
    path.resolve(req.targetPath) === path.resolve(req.targetDir)
  ) {
    throw new MupError(EXIT.RUNTIME, 'refusing to install to unsafe target path: ' + req.targetPath, {
      reason: 'the target must be an absolute .app path strictly inside install.dir',
    });
  }
  if (req.home !== undefined && req.home !== '') {
    if (!isUnder(req.home, req.targetDir) || !isUnder(req.home, req.targetPath)) {
      throw new MupError(EXIT.RUNTIME, 'refusing to install outside $HOME: ' + req.targetPath, {
        reason: 'install.dir and the target must stay inside $HOME (manifest V8)',
        hint: 'fix install.dir in the manifest or config.json',
      });
    }
  }
  const cacheFile = path.join(paths.cacheDir, cacheFileName(req.id, req.version, req.artifact.format));
  const plan: InstallPlanSummary = {
    id: req.id,
    version: req.version,
    source: req.source,
    format: req.artifact.format,
    url: req.artifact.url,
    ...(req.artifact.sha256 ? { sha256: req.artifact.sha256 } : {}),
    targetDir: req.targetDir,
    targetPath: req.targetPath,
    cacheFile,
    stateFile: paths.stateFile,
  };
  const actions = [
    'acquire ' + req.artifact.format + ' artifact from ' + req.artifact.url,
    'verify sha256 ' + (req.artifact.sha256 ?? '(not provided)'),
    'unpack ' + req.artifact.format + ' artifact',
    'install ' + req.targetPath,
    'write ' + paths.stateFile,
  ];
  if (req.dryRun) {
    return {
      id: req.id,
      version: req.version,
      path: req.targetPath,
      sha256: req.artifact.sha256,
      warnings: [],
      dryRun: true,
      actions,
      plan,
    };
  }
  ensureDir(paths.cacheDir);
  ensureDir(req.targetDir);
  if (!isWritable(req.targetDir)) {
    throw new MupError(EXIT.CANCELLED, 'permission denied: ' + req.targetDir, {
      reason: 'the install directory is not writable by the current user',
      hint: 'choose another install.dir in config.json or fix permissions',
    });
  }
  // A forced replace must never lose the old bundle: move it aside inside
  // targetDir (same volume, so rename is atomic) and delete it only after the
  // new bundle is installed. --no-backup skips the long-term copy in
  // backups/<id>/, not this safety net, so a failed download/verify still
  // leaves the previous version running.
  let displaced: string | null = null;
  if (pathExists(req.targetPath)) {
    if (!req.force) {
      throw new MupError(EXIT.RUNTIME, 'target exists and is not managed by mup: ' + req.targetPath, {
        reason: 'mup refuses to overwrite a bundle it does not own',
        hint: 'move the bundle away, or run mup remove if it is managed by mup',
      });
    }
    displaced = path.join(
      req.targetDir,
      '.mup-replaced-' + path.basename(req.targetPath) + '-' + String(process.pid) + '-' + randomSuffix(),
    );
    try {
      renameSync(req.targetPath, displaced);
    } catch (err) {
      throw new MupError(EXIT.RUNTIME, 'failed to move the existing bundle aside: ' + req.targetPath, {
        reason: (err as Error).message,
        hint: 'the installed bundle was left untouched',
      });
    }
  }
  const workDir = mkdtempSync(path.join(tmpdir(), 'mup-unpack-'));
  const warnings: string[] = [];
  let copied = false;
  let keepCache = false;
  try {
    await acquireArtifact(req.artifact.url, cacheFile, {
      id: req.id,
      allowHttp: req.allowInsecureHttp === true,
      ...(req.artifact.headers !== undefined ? { headers: { ...req.artifact.headers } } : {}),
      ...(req.onProgress !== undefined
        ? { onProgress: (progress: { received: number; total?: number }) => req.onProgress?.({ phase: 'download', ...progress }) }
        : {}),
    });
    req.onProgress?.({ phase: 'verify' });
    let actualSha: string;
    try {
      actualSha = await verifySha256(cacheFile, req.artifact.sha256, { id: req.id });
    } catch (err) {
      if (err instanceof MupError && err.message.startsWith('SHA-256 mismatch')) keepCache = true;
      throw err;
    }
    if (!req.artifact.sha256) {
      warnings.push(req.id + ' has no sha256; installed without verification');
    }
    req.onProgress?.({ phase: 'unpack' });
    const unpacked = unpackArtifact(req.artifact, cacheFile, workDir);
    for (const warning of unpacked.warnings) warnings.push(warning);
    req.onProgress?.({ phase: 'copy' });
    copyApp(unpacked.appPath, req.targetPath);
    copied = true;
    const info = readBundleInfo(req.targetPath);
    if (info.version === undefined) {
      throw new MupError(EXIT.VERIFY, 'unpacked bundle is missing a readable Info.plist: ' + req.targetPath, {
        reason: 'plutil could not read CFBundleShortVersionString from Contents/Info.plist',
        hint: 'the artifact is not a valid .app bundle',
      });
    }
    if (info.version !== req.version) {
      warnings.push(req.id + ' bundle version ' + info.version + ' does not match manifest version ' + req.version);
    }
    req.onProgress?.({ phase: 'signature' });
    const signature = checkSignature(req.targetPath);
    if (signature.codesign === 'fail' && !req.force) {
      warnings.push(req.id + ' is not signed or its signature is invalid; installed anyway (P0 records signatures without blocking, A10)');
    }
    const record: InstalledRecord = {
      version: req.version,
      source: req.source,
      installedAt: new Date().toISOString(),
      path: req.targetPath,
      // The directory this install actually used. remove validates the
      // recorded path against this value, so a later config change cannot
      // widen what mup is allowed to delete.
      installDir: req.targetDir,
      bundleId: info.bundleId ?? req.artifact.bundleId,
      sha256: actualSha,
      artifactIndex: req.artifactIndex,
      signature,
      ...(req.hold === true ? { hold: true } : {}),
      ...(req.requestedVersion !== undefined ? { requestedVersion: req.requestedVersion } : {}),
    };
    saveState(setInstalled(loadState(root), req.id, record), root);
    if (displaced !== null) {
      // The new bundle is in place and recorded; the displaced one is garbage.
      try {
        rmRf(displaced);
      } catch {
        warnings.push('could not delete the replaced bundle at ' + displaced + '; remove it manually');
      }
    }
    return {
      id: req.id,
      version: req.version,
      path: req.targetPath,
      bundleId: record.bundleId,
      sha256: actualSha,
      signature,
      warnings,
      dryRun: false,
      actions,
      plan,
    };
  } catch (err) {
    // A failed replace must leave the disk at the previous version: drop the
    // half-installed bundle, then move the displaced one back. If the rename
    // back fails the error names where the old bundle is instead of losing it.
    try {
      if (pathExists(req.targetPath)) rmRf(req.targetPath);
    } catch {
      /* best effort: never leave a half-installed bundle behind */
    }
    let keptAt: string | null = displaced;
    if (displaced !== null) {
      try {
        renameSync(displaced, req.targetPath);
        keptAt = null;
      } catch {
        /* keep the note: the caller learns where the old bundle is */
      }
    }
    throw withRestoreNote(err, keptAt);
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* temp cleanup must not mask the install error */
    }
    if (!keepCache) {
      try {
        rmSync(cacheFile, { force: true });
      } catch {
        /* best effort cache cleanup */
      }
    }
  }
}

export interface RemoveRequest {
  id: string;
  root?: string;
  /** override install.dir; defaults to config.json install.dir */
  targetDir?: string;
  dryRun?: boolean;
}

export interface RemoveOutcome {
  id: string;
  version: string;
  path: string;
  /**
   * True when the bundle was already gone: the stale installed.json record was
   * dropped and no file was deleted. Callers test this field instead of
   * matching the human warning text.
   */
  alreadyMissing: boolean;
  warnings: string[];
  dryRun: boolean;
  actions: string[];
}

/**
 * Remove one managed .app: safety-check the recorded path, refuse running
 * bundles, delete only that bundle, then remove the installed.json record.
 * P0 never touches uninstall.paths / user data (Q2, N13).
 */
export function removePackage(req: RemoveRequest): RemoveOutcome {
  const root = resolveRoot(req.root);
  const paths = rootPaths(root);
  const state = loadState(root);
  const record = getInstalled(state, req.id);
  if (record === undefined) {
    throw new MupError(EXIT.NOT_FOUND, 'package "' + req.id + '" is not installed', {
      reason: 'no installed.json record exists for ' + req.id,
      hint: 'mup list shows installed packages',
    });
  }
  // Prefer the directory recorded at install time (config install.dir may
  // have changed since), then an explicit override, then config.json.
  const recordedDir =
    typeof record.installDir === 'string' && record.installDir !== '' ? record.installDir : undefined;
  const targetDir =
    recordedDir !== undefined && path.isAbsolute(recordedDir)
      ? recordedDir
      : req.targetDir ?? installDirOf(loadConfig(root).config);
  const targetPath = record.path;
  if (
    typeof targetPath !== 'string' ||
    !path.isAbsolute(targetPath) ||
    !targetPath.endsWith('.app') ||
    isUnsafePath(targetPath) ||
    !isUnder(targetDir, targetPath) ||
    path.resolve(targetPath) === path.resolve(targetDir)
  ) {
    throw new MupError(EXIT.RUNTIME, 'refusing to remove unsafe path: ' + String(targetPath), {
      reason: 'the recorded path must be an absolute .app under install.dir (' + targetDir + ')',
      hint: 'inspect installed.json and remove the record manually if it is corrupt',
    });
  }
  const actions = ['remove ' + targetPath, 'remove installed.json record for ' + req.id];
  const warnings: string[] = [];
  const alreadyMissing = !pathExists(targetPath);
  if (req.dryRun) {
    return {
      id: req.id,
      version: record.version,
      path: targetPath,
      alreadyMissing,
      warnings,
      dryRun: true,
      actions,
    };
  }
  const running = appIsRunning(targetPath);
  if (running.running) {
    throw new MupError(EXIT.RUNTIME, req.id + ' is running (pid ' + String(running.pid) + '); quit it and retry', {
      reason: 'mup never terminates a running application (Q7)',
    });
  }
  if (!alreadyMissing) {
    try {
      rmSync(targetPath, { recursive: true, force: false });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const denied = code === 'EACCES' || code === 'EPERM';
      throw new MupError(denied ? EXIT.CANCELLED : EXIT.RUNTIME, (denied ? 'permission denied: ' : 'failed to remove ') + targetPath, {
        reason: (err as Error).message,
        hint: 'the installed.json record was kept; fix the problem and retry',
      });
    }
  } else {
    warnings.push('warning: ' + targetPath + ' was already missing; removed the stale record');
  }
  const next = removeInstalled(state, req.id);
  if (next !== null) saveState(next, root);
  return {
    id: req.id,
    version: record.version,
    path: targetPath,
    alreadyMissing,
    warnings,
    dryRun: false,
    actions,
  };
}
