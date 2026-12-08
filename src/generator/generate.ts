import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { EXIT, MupError } from '../core/errors.js';
import { sha256File, isDirectory, isWritable, rmRf } from '../platform/fsx.js';
import { acquireArtifact, verifySha256 } from '../platform/download.js';
import type { Arch, Artifact, Manifest } from '../types.js';
import { selectAsset, formatOf, formatFromContentType } from './assets.js';
import { emitManifest } from './emit.js';
import type { EmitResult } from './emit.js';
import { fetchRelease, parseGithubInput, releaseLabel } from './github.js';
import { assertArchMatches, inspectArchive, inspectBundle } from './inspect.js';
import {
  cleanDescription, escapeRegExp, inferBundleName, normalizeMinOs, requireVersion, stripTag,
  titleCaseRepo, vendorFromBundleId, versionFromTag,
} from './naming.js';
import { appId, githubId, normalizeId } from './id.js';
import type { GenDeps, GenOptions, GenResult, InspectedBundle, ReleaseAsset, ReleaseInfo } from './types.js';

interface BuildInput {
  id: string;
  name: string;
  version: string;
  description?: string;
  homepage?: string;
  vendor?: string;
  source: 'github' | 'local-app' | 'direct-url';
  ref: string;
  upstreamUrl?: string;
  syncedAt: string;
  commit?: string;
  minOs?: string;
  arch: Arch;
  format: 'dmg' | 'zip' | 'tar' | 'iso';
  url: string;
  sha256?: string;
  size?: number;
  bundleId?: string;
  bundleName: string;
  strategy: 'managed' | 'self' | 'manual';
  notes: string[];
  convertedAt: string;
  toolVersion: string;
}

function buildManifest(input: BuildInput): Manifest {
  const artifact = {} as Artifact;
  artifact.type = 'app';
  artifact.format = input.format;
  artifact.url = input.url;
  if (input.sha256 !== undefined) artifact.sha256 = input.sha256;
  if (input.size !== undefined) artifact.size = input.size;
  artifact.arch = [input.arch];
  if (input.bundleId !== undefined) artifact.bundleId = input.bundleId;
  artifact.bundleName = input.bundleName;
  artifact.install = { scope: 'user', dir: '~/Applications' };
  const manifest: Manifest = {
    schemaVersion: 1,
    id: input.id,
    name: input.name,
    version: input.version,
    artifacts: [],
  };
  if (input.description !== undefined) manifest.description = input.description;
  if (input.homepage !== undefined) manifest.homepage = input.homepage;
  if (input.vendor !== undefined) manifest.vendor = input.vendor;
  manifest.upstream = {
    source: input.source,
    ref: input.ref,
    syncedAt: input.syncedAt,
  };
  if (input.upstreamUrl !== undefined) manifest.upstream.url = input.upstreamUrl;
  if (input.commit !== undefined) manifest.upstream.commit = input.commit;
  manifest.os = {};
  if (input.minOs !== undefined) manifest.os.min = input.minOs;
  manifest.os.arch = [input.arch];
  manifest.artifacts = [artifact];
  manifest.update = { strategy: input.strategy };
  if (input.bundleId !== undefined) manifest.uninstall = { bundleIds: [input.bundleId] };
  const notes = input.notes.filter((note) => note.length > 0).join('; ');
  if (notes.length > 0) manifest.notes = notes.length > 500 ? notes.slice(0, 500) : notes;
  manifest.provenance = {
    converter: { name: 'mup-gen', version: input.toolVersion, protocol: 1 },
    convertedAt: input.convertedAt,
    sourceRepo: input.source === 'github' ? 'github:' + input.ref : input.source === 'direct-url' ? 'direct-url' : 'local-app',
  };
  return manifest;
}

function genResult(manifest: Manifest, warnings: string[], emitted: EmitResult): GenResult {
  return {
    manifest,
    path: emitted.path,
    warnings,
    submitIndex: emitted.submitIndex,
    alreadyPresent: emitted.alreadyPresent,
    submitState: emitted.submitState,
    overwritten: emitted.overwritten,
    conflict: emitted.conflict,
    differences: emitted.differences,
    differenceCount: emitted.differenceCount,
    comparisonError: emitted.comparisonError,
    dryRun: emitted.dryRun,
  };
}

function digestOf(asset: ReleaseAsset, verbose: boolean, warn: (message: string) => void): string | undefined {
  if (asset.digest === null || asset.digest === undefined || asset.digest.length === 0) return undefined;
  const match = asset.digest.match(/^sha256:([a-f0-9]{64})$/);
  if (match !== null) return match[1];
  if (verbose) warn('warning: ignoring malformed asset digest "' + asset.digest + '"');
  return undefined;
}

function commitOf(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  return /^[a-f0-9]{40}$/i.test(value) ? value : undefined;
}

function notesForBundle(bundle: InspectedBundle, noInspect: boolean, noSha: boolean): string[] {
  const notes: string[] = [];
  if (bundle.uiElement) notes.push('Declares LSUIElement in Info.plist (menu-bar/background mode; still visible in Applications)');
  if (bundle.bundleVersion !== undefined && bundle.shortVersion !== undefined
    && bundle.bundleVersion !== bundle.shortVersion) {
    notes.push('CFBundleVersion ' + bundle.bundleVersion);
  }
  if (noInspect) notes.push('Generated without inspecting the bundle; bundleId and os.min unknown');
  if (noSha) notes.push('sha256 not provided; update.strategy=manual');
  return notes;
}

function checkMaxSize(asset: ReleaseAsset, maxMb: number): void {
  if (asset.size > maxMb * 1024 * 1024) {
    throw new MupError(EXIT.VERIFY, 'asset is larger than --max-download-mb (' + maxMb + ' MB)', {
      reason: asset.name + ' is ' + asset.size + ' bytes',
      hint: 'raise --max-download-mb if this download is expected',
    });
  }
}

function directAssetFormat(
  assetName: string | undefined,
  assets: ReleaseAsset[],
  explicit: 'dmg' | 'zip' | 'tar' | 'iso' | undefined,
): 'dmg' | 'zip' | 'tar' | 'pkg' | 'iso' | undefined {
  if (assetName === undefined) return explicit;
  if (explicit !== undefined) return explicit;
  const asset = assets.find((candidate) => candidate.name === assetName);
  if (asset === undefined) return undefined;
  const named = formatOf(asset.name);
  if (named !== null) return named;
  const typed = formatFromContentType(asset.content_type);
  if (typed !== null) return typed;
  throw new MupError(EXIT.USAGE, 'cannot infer the artifact format for direct asset "' + asset.name + '"', {
    hint: 'pass --format dmg, --format zip, --format tar or --format iso',
  });
}

export async function generateGithub(rawInput: string, opts: GenOptions, deps: GenDeps, warnings: string[]): Promise<GenResult> {
  const parsed = parseGithubInput(rawInput);
  const input = { ...parsed, tag: opts.tag ?? parsed.tag };
  const release = await fetchRelease(input, {
    version: deps.version,
    token: process.env.MUP_GEN_GITHUB_TOKEN ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN,
    fetchImpl: deps.fetchImpl,
    verbose: opts.verbose,
    warn: (message) => warnings.push(message),
  });
  const label = releaseLabel(input, input.tag);
  const explicitPattern = opts.assetPattern;
  const defaultPattern = parsed.asset === undefined ? undefined : escapeRegExp(parsed.asset);
  const formatHint = directAssetFormat(parsed.asset, release.assets, opts.format);
  let chosen;
  try {
    chosen = selectAsset(release.assets, { arch: opts.arch ?? deps.hostArch, pattern: explicitPattern ?? defaultPattern, label, format: formatHint });
  } catch (err) {
    if (explicitPattern === undefined && defaultPattern !== undefined && opts.tag !== undefined) {
      chosen = selectAsset(release.assets, { arch: opts.arch ?? deps.hostArch, label, format: opts.format });
    } else {
      throw err;
    }
  }
  if (chosen.format === 'pkg') {
    throw new MupError(EXIT.UNSUPPORTED, 'pkg assets are not supported (N3)', {
      reason: chosen.asset.name,
      hint: 'add a .dmg or .zip release asset',
    });
  }
  const tag = release.tag_name.length > 0 ? release.tag_name : (input.tag ?? '');
  const digest = digestOf(chosen.asset, opts.verbose, (message) => warnings.push(message));
  const arch = opts.archExplicit && opts.arch !== undefined ? opts.arch : chosen.arch;
  const bundleNameFromAsset = inferBundleName(chosen.asset.name);
  const convertedAt = deps.now;
  const repoRef = input.owner + '/' + input.repo;

  if (opts.noInspect) {
    const version = versionFromTag(tag);
    const bundleName = opts.bundleName ?? bundleNameFromAsset;
    if (bundleName === undefined) {
      throw new MupError(EXIT.RUNTIME, 'cannot infer bundleName from asset "' + chosen.asset.name + '"', {
        hint: 'pass --bundle-name <Name>.app with --no-inspect',
      });
    }
    warnings.push('warning: --no-inspect: bundleId and os.min are unknown; install verification is limited');
    if (opts.bundleName === undefined) {
      warnings.push('warning: --no-inspect: inferred bundleName ' + bundleName + ' from the asset name');
    }
    const manifest = buildManifest({
      id: opts.id ?? githubId(input.repo),
      name: titleCaseRepo(input.repo),
      version,
      description: cleanDescription(release.body),
      homepage: 'https://github.com/' + repoRef,
      vendor: input.owner,
      source: 'github',
      ref: repoRef,
      upstreamUrl: 'https://github.com/' + repoRef,
      syncedAt: convertedAt,
      commit: commitOf(release.target_commitish),
      arch,
      format: chosen.format,
      url: chosen.asset.browser_download_url,
      sha256: digest,
      size: chosen.asset.size > 0 ? chosen.asset.size : undefined,
      bundleId: opts.bundleId,
      bundleName,
      strategy: digest === undefined ? 'manual' : 'managed',
      notes: ['Generated without inspecting the bundle; bundleId and os.min unknown'],
      convertedAt,
      toolVersion: deps.version,
    });
    const emitted = emitManifest(manifest, { out: opts.out, submit: opts.submit, id: manifest.id, dryRun: opts.dryRun, force: opts.force }, deps);
    warnings.push(...emitted.warnings);
    return genResult(manifest, warnings, emitted);
  }

  const work = mkdtempSync(join(tmpdir(), 'mup-gen-'));
  try {
    checkMaxSize(chosen.asset, opts.maxDownloadMb);
    const archive = join(work, chosen.asset.name);
    await acquireArtifact(chosen.asset.browser_download_url, archive, {
      id: opts.id ?? githubId(input.repo),
      timeoutMs: 600_000,
      expectedSha256: digest,
    });
    if (digest !== undefined) {
      await verifySha256(archive, digest, { id: opts.id ?? githubId(input.repo) });
    }
    const size = statSync(archive).size;
    if (chosen.asset.size > 0 && size !== chosen.asset.size) {
      throw new MupError(EXIT.VERIFY, 'downloaded asset size does not match the release metadata', {
        reason: 'expected ' + chosen.asset.size + ' bytes, got ' + size,
      });
    }
    if (size > opts.maxDownloadMb * 1024 * 1024) {
      throw new MupError(EXIT.VERIFY, 'asset is larger than --max-download-mb (' + opts.maxDownloadMb + ' MB)', {
        hint: 'raise --max-download-mb if this download is expected',
      });
    }
    const actualSha = await sha256File(archive);
    const bundle = inspectArchive(archive, chosen.format, join(work, 'work'), deps.run);
    assertArchMatches(bundle.archs, opts.arch ?? deps.hostArch, opts.archExplicit);
    const manifestArch: Arch = bundle.archs.length === 1 ? bundle.archs[0] : 'universal';
    const version = requireVersion(bundle.shortVersion ?? bundle.bundleVersion ?? stripTag(tag), 'Info.plist/tag');
    const bundleId = opts.bundleId ?? bundle.bundleId;
    const manifest = buildManifest({
      id: opts.id ?? githubId(input.repo),
      name: bundle.displayName ?? bundle.bundleName?.replace(/\.app$/i, '') ?? titleCaseRepo(input.repo),
      version,
      description: cleanDescription(release.body),
      homepage: 'https://github.com/' + repoRef,
      vendor: input.owner,
      source: 'github',
      ref: repoRef,
      upstreamUrl: 'https://github.com/' + repoRef,
      syncedAt: convertedAt,
      commit: commitOf(release.target_commitish),
      minOs: normalizeMinOs(bundle.minOs),
      arch: manifestArch,
      format: chosen.format,
      url: chosen.asset.browser_download_url,
      sha256: actualSha,
      size,
      bundleId,
      bundleName: opts.bundleName ?? bundle.bundleName ?? chosen.asset.name,
      strategy: bundle.sparkle ? 'self' : 'managed',
      notes: notesForBundle(bundle, false, false),
      convertedAt,
      toolVersion: deps.version,
    });
    const emitted = emitManifest(manifest, { out: opts.out, submit: opts.submit, id: manifest.id, dryRun: opts.dryRun, force: opts.force }, deps);
    warnings.push(...emitted.warnings);
    return genResult(manifest, warnings, emitted);
  } finally {
    rmRf(work);
  }
}

function formatFromUrl(
  raw: string,
  fallback?: 'dmg' | 'zip' | 'tar' | 'iso',
): { format: 'dmg' | 'zip' | 'tar' | 'iso'; url: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new MupError(EXIT.USAGE, 'invalid artifact URL: ' + raw);
  }
  if (url.protocol === 'http:') {
    throw new MupError(EXIT.UNSUPPORTED, 'refusing insecure http artifact URL', {
      hint: 'use an https URL',
    });
  }
  if (url.protocol !== 'https:') {
    throw new MupError(EXIT.USAGE, 'artifact URL must use https: ' + raw);
  }
  const pathname = url.pathname.toLowerCase();
  if (pathname.endsWith('.pkg')) {
    throw new MupError(EXIT.UNSUPPORTED, 'pkg artifacts are not supported (N3)');
  }
  const named = formatOf(pathname);
  if (named === 'pkg') {
    throw new MupError(EXIT.UNSUPPORTED, 'pkg artifacts are not supported (N3)');
  }
  if (named === null) {
    if (fallback !== undefined) return { format: fallback, url: raw };
    throw new MupError(EXIT.USAGE, 'cannot infer the artifact format from ' + raw, {
      hint: 'use a .dmg/.zip/.tar.gz URL or pass --format dmg|zip|tar|iso',
    });
  }
  return { format: named, url: raw };
}

/** File name in the URL path (decoded); empty when the URL has no path. */
function urlFileName(raw: string): string {
  try {
    const url = new URL(raw);
    const last = url.pathname.split('/').filter((part) => part.length > 0).pop() ?? '';
    return decodeURIComponent(last);
  } catch {
    return '';
  }
}

function extensionFor(format: 'dmg' | 'zip' | 'tar' | 'iso'): string {
  return format === 'tar' ? 'tar.gz' : format;
}

/** Ref kept in upstream.ref: host + path, without query or fragment. */
function urlRef(raw: string): string {
  try {
    const url = new URL(raw);
    return url.host + url.pathname;
  } catch {
    return raw;
  }
}

function packApp(appPath: string, archive: string, force: boolean, run: GenDeps['run']): void {
  if (!archive.toLowerCase().endsWith('.zip')) {
    throw new MupError(EXIT.USAGE, '--archive must name a .zip file');
  }
  const parent = dirname(archive);
  if (!isDirectory(parent) || !isWritable(parent)) {
    throw new MupError(EXIT.RUNTIME, 'archive directory is not writable: ' + parent);
  }
  if (existsSync(archive)) {
    if (!force) {
      throw new MupError(EXIT.RUNTIME, 'refusing to overwrite ' + archive, { hint: 'pass --force' });
    }
    rmSync(archive, { force: true });
  }
  const result = run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, archive], { timeoutMs: 120_000 });
  if (!result.ok) {
    throw new MupError(EXIT.RUNTIME, 'failed to create archive ' + archive, {
      reason: result.errorMessage ?? result.stderr.trim() ?? 'ditto failed',
    });
  }
}

export async function generateApp(appPath: string, opts: GenOptions, deps: GenDeps, warnings: string[]): Promise<GenResult> {
  if (!existsSync(appPath)) {
    throw new MupError(EXIT.RUNTIME, 'app bundle not found: ' + appPath);
  }
  if (!isDirectory(appPath)) {
    throw new MupError(EXIT.USAGE, 'not a directory: ' + appPath);
  }
  if (!appPath.toLowerCase().endsWith('.app')) {
    throw new MupError(EXIT.NOT_FOUND, 'path is not an .app bundle: ' + appPath);
  }
  const urlText = opts.url;
  if (urlText === undefined) throw new MupError(EXIT.USAGE, 'app mode requires --url');
  let format: 'dmg' | 'zip' | 'tar' | 'iso';
  let sha = opts.sha256;
  let size: number | undefined;
  if (opts.archive !== undefined) {
    packApp(appPath, opts.archive, opts.force, deps.run);
    format = 'zip';
    const actual = await sha256File(opts.archive);
    if (sha !== undefined && sha !== actual) {
      throw new MupError(EXIT.RUNTIME, '--sha256 does not match the created archive', {
        reason: 'expected ' + sha + ', got ' + actual,
      });
    }
    sha = actual;
    size = statSync(opts.archive).size;
  } else {
    const parsed = formatFromUrl(urlText);
    format = opts.format ?? parsed.format;
  }
  const bundle = inspectBundle(appPath, deps.run);
  assertArchMatches(bundle.archs, opts.arch ?? deps.hostArch, opts.archExplicit);
  const manifestArch: Arch = bundle.archs.length === 1 ? bundle.archs[0] : 'universal';
  const id = opts.id ?? appId(appPath);
  const name = bundle.displayName ?? bundle.bundleName?.replace(/\.app$/i, '') ?? basename(appPath).replace(/\.app$/i, '');
  const version = requireVersion(bundle.shortVersion ?? bundle.bundleVersion, 'Info.plist');
  const bundleId = opts.bundleId ?? bundle.bundleId;
  const noSha = sha === undefined;
  if (noSha) warnings.push('warning: no sha256 provided; update.strategy=manual');
  const manifest = buildManifest({
    id,
    name,
    version,
    vendor: vendorFromBundleId(bundleId),
    source: 'local-app',
    ref: basename(appPath),
    syncedAt: deps.now,
    minOs: normalizeMinOs(bundle.minOs),
    arch: manifestArch,
    format,
    url: urlText,
    sha256: sha,
    size,
    bundleId,
    bundleName: opts.bundleName ?? bundle.bundleName ?? basename(appPath),
    strategy: bundle.sparkle ? 'self' : noSha ? 'manual' : 'managed',
    notes: notesForBundle(bundle, false, noSha),
    convertedAt: deps.now,
    toolVersion: deps.version,
  });
  const emitted = emitManifest(manifest, { out: opts.out, submit: opts.submit, id: manifest.id, dryRun: opts.dryRun, force: opts.force }, deps);
  warnings.push(...emitted.warnings);
  return genResult(manifest, warnings, emitted);
}

/**
 * url mode: download a direct https artifact, inspect the bundle inside it and
 * generate the manifest from what the artifact actually contains.
 */
export async function generateUrl(rawUrl: string, opts: GenOptions, deps: GenDeps, warnings: string[]): Promise<GenResult> {
  const parsed = formatFromUrl(rawUrl, opts.format);
  const format = opts.format ?? parsed.format;
  const fileName = urlFileName(rawUrl);
  const idBase = fileName.replace(/\.(?:dmg|zip|tar\.gz|tgz|tar|iso)$/i, '');
  const work = mkdtempSync(join(tmpdir(), 'mup-gen-url-'));
  try {
    const archive = join(work, 'artifact.' + extensionFor(format));
    await acquireArtifact(rawUrl, archive, {
      id: opts.id,
      timeoutMs: 600_000,
      expectedSha256: opts.sha256,
    });
    if (opts.sha256 !== undefined) {
      await verifySha256(archive, opts.sha256, { id: opts.id });
    }
    const size = statSync(archive).size;
    if (size > opts.maxDownloadMb * 1024 * 1024) {
      throw new MupError(EXIT.VERIFY, 'asset is larger than --max-download-mb (' + opts.maxDownloadMb + ' MB)', {
        hint: 'raise --max-download-mb if this download is expected',
      });
    }
    const actualSha = await sha256File(archive);
    const bundle = inspectArchive(archive, format, join(work, 'work'), deps.run);
    assertArchMatches(bundle.archs, opts.arch ?? deps.hostArch, opts.archExplicit);
    const manifestArch: Arch = bundle.archs.length === 1 ? bundle.archs[0] : 'universal';
    const version = requireVersion(bundle.shortVersion ?? bundle.bundleVersion, 'Info.plist');
    const bundleId = opts.bundleId ?? bundle.bundleId;
    const fallbackName = bundle.bundleName?.replace(/\.app$/i, '') ?? fileName;
    const id = opts.id ?? normalizeId(idBase.length > 0 ? idBase : fallbackName);
    if (id.length === 0) {
      throw new MupError(EXIT.RUNTIME, 'cannot derive a package id from the URL; pass --id', {
        reason: 'the URL path does not end in a usable file name',
      });
    }
    const manifest = buildManifest({
      id,
      name: bundle.displayName ?? bundle.bundleName?.replace(/\.app$/i, '') ?? id,
      version,
      vendor: vendorFromBundleId(bundleId),
      source: 'direct-url',
      ref: urlRef(rawUrl),
      upstreamUrl: rawUrl,
      syncedAt: deps.now,
      minOs: normalizeMinOs(bundle.minOs),
      arch: manifestArch,
      format,
      url: rawUrl,
      sha256: actualSha,
      size,
      bundleId,
      bundleName: opts.bundleName ?? bundle.bundleName ?? 'Application.app',
      strategy: bundle.sparkle ? 'self' : 'managed',
      notes: notesForBundle(bundle, false, false),
      convertedAt: deps.now,
      toolVersion: deps.version,
    });
    const emitted = emitManifest(manifest, { out: opts.out, submit: opts.submit, id: manifest.id, dryRun: opts.dryRun, force: opts.force }, deps);
    warnings.push(...emitted.warnings);
    return genResult(manifest, warnings, emitted);
  } finally {
    rmRf(work);
  }
}
export type { BuildInput };
