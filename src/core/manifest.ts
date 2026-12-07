/**
 * Manifest loading and semantic validation (requirements V1-V12).
 *
 * Two layers: the JSON Schema (structural, V2) via src/core/schema, then the
 * hand-written rules below for things a schema cannot express (URL schemes,
 * source containment, install target safety, unsupported features). All
 * failures are MupError so the CLI can print one consistent diagnostic.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Arch, Artifact, Manifest } from '../types.js';
import { EXIT, MupError, type ExitCode } from './errors.js';
import { isUnsafePath, isUnder } from './paths.js';
import { homeDir } from './paths.js';
import { compareVersions } from './version.js';
import { validateAgainstSchema } from './schema/validator.js';
import { manifestSchema } from './schema/manifest-schema.generated.js';

export type ManifestRule = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6' | 'V7' | 'V8' | 'V9' | 'V10' | 'V11' | 'V12';

export interface ManifestIssue {
  rule: ManifestRule;
  detail: string;
  /**
   * Machine-readable sub-code for callers that must map one rule to different
   * exit codes (e.g. V8 "system-scope" -> 7 but V8 "dir outside $HOME" -> 1).
   * Consumers match on this field, never on the human-readable detail text.
   */
  code?: string;
}

/** MupError raised for a rejected manifest, tagged with structured rules. */
export type ManifestError = MupError & {
  /** rule of the first (primary) issue, e.g. "V8" */
  rule?: ManifestRule;
  /** every issue in document order, including the primary one */
  issues?: ManifestIssue[];
};

export interface ManifestCheckOptions {
  /** path of the manifest file (V3 filename check, diagnostics) */
  manifestPath?: string;
  /** repo root; file:// artifact URLs must resolve inside it (V6) */
  sourceRoot?: string;
  /** id the caller expected from the index entry (V3) */
  expectedId?: string;
  /** override $HOME for tests */
  home?: string;
  /** host architecture for V11 */
  hostArch?: Arch;
  /** host macOS version for V12 */
  osVersion?: string;
  /** install performs V10-V12; plain loading only performs V1-V9 */
  phase?: 'load' | 'install';
  /**
   * A30: repository sync indexes a package whose artifact URL is plain http
   * (it must stay visible in `mup search`), while install still refuses it
   * with 7 via V5. Only sync passes true.
   */
  allowInsecureArtifacts?: boolean;
}

/** Exit code for a rule: unsupported features map to 7, everything else to 1. */
export function exitCodeForRule(rule: ManifestRule): ExitCode {
  if (rule === 'V10' || rule === 'V11' || rule === 'V12') return EXIT.UNSUPPORTED;
  return EXIT.RUNTIME;
}

function expandWithHome(input: string, home: string): string {
  if (input === '~') return home;
  if (input.startsWith('~/')) return path.join(home, input.slice(2));
  return input;
}

function artifactUrlScheme(url: string): string | null {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url);
  return match ? match[1].toLowerCase() : null;
}

function asArtifacts(value: unknown): Artifact[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is Artifact => entry !== null && typeof entry === 'object' && !Array.isArray(entry),
  );
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function idOf(value: unknown, opts: ManifestCheckOptions): string {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const id = (value as Record<string, unknown>).id;
    if (typeof id === 'string' && id !== '') return id;
  }
  if (opts.expectedId) return opts.expectedId;
  if (opts.manifestPath) return path.basename(opts.manifestPath).replace(/\.json$/i, '');
  return '<unknown>';
}

/** Run every semantic rule (V1 is JSON parsing, handled by loadManifest). */
export function checkManifestRules(value: unknown, opts: ManifestCheckOptions = {}): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return [{ rule: 'V2', detail: '$: must be a JSON object' }];
  }
  const manifest = value as Partial<Manifest> & Record<string, unknown>;
  const home = opts.home ?? homeDir();

  if (typeof manifest.version === 'string' && manifest.version.trim() === '') {
    issues.push({ rule: 'V4', detail: 'version must not be empty' });
  }

  if (opts.expectedId !== undefined && manifest.id !== opts.expectedId) {
    issues.push({
      rule: 'V3',
      detail: 'id "' + String(manifest.id) + '" does not match index entry "' + opts.expectedId + '"',
    });
  } else if (opts.expectedId === undefined && opts.manifestPath && typeof manifest.id === 'string') {
    const stem = path.basename(opts.manifestPath).replace(/\.json$/i, '');
    if (stem !== manifest.id) {
      issues.push({
        rule: 'V3',
        detail: 'id "' + manifest.id + '" does not match file name "' + path.basename(opts.manifestPath) + '"',
      });
    }
  }

  const artifacts = asArtifacts(manifest.artifacts);
  artifacts.forEach((artifact, index) => {
    const at = 'artifacts[' + index + '].url';
    if (typeof artifact.url !== 'string') return;
    const scheme = artifactUrlScheme(artifact.url);
    if (scheme === null) {
      issues.push({ rule: 'V5', detail: at + ': url must be an absolute URI' });
    } else if (scheme === 'http') {
      if (opts.allowInsecureArtifacts !== true) {
        issues.push({ rule: 'V5', code: 'http-artifact', detail: at + ': http is not allowed, use https' });
      }
    } else if (scheme !== 'https' && scheme !== 'file') {
      issues.push({ rule: 'V5', detail: at + ': unsupported URL scheme "' + scheme + '"' });
    } else if (scheme === 'file' && opts.sourceRoot) {
      try {
        const resolved = fileURLToPath(artifact.url);
        if (!isUnder(opts.sourceRoot, resolved)) {
          issues.push({
            rule: 'V6',
            detail: at + ': file artifact must stay inside the source root',
          });
        }
      } catch {
        issues.push({ rule: 'V6', detail: at + ': malformed file URL' });
      }
    }

    if (typeof artifact.sha256 === 'string' && !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
      issues.push({
        rule: 'V7',
        detail: 'artifacts[' + index + '].sha256: must be 64 lowercase hex characters',
      });
    }

    const install = artifact.install;
    if (install === null || typeof install !== 'object') return;
    if (install.scope !== 'user') {
      issues.push({
        rule: 'V8',
        code: 'system-scope',
        detail: 'artifacts[' + index + '].install.scope: only "user" is supported in P0',
      });
      return;
    }
    if (typeof install.dir !== 'string' || install.dir === '') return;
    const expanded = expandWithHome(install.dir, home);
    if (!path.isAbsolute(expanded)) {
      issues.push({
        rule: 'V8',
        detail: 'artifacts[' + index + '].install.dir: must be absolute or start with ~/',
      });
      return;
    }
    const target = path.resolve(expanded);
    if (!isUnder(home, target)) {
      issues.push({
        rule: 'V8',
        detail: 'artifacts[' + index + '].install.dir: must stay inside $HOME',
      });
    }
  });

  const uninstallPaths = asStringArray(manifest.uninstall?.paths);
  uninstallPaths.forEach((entry, index) => {
    if (isUnsafePath(entry)) {
      issues.push({ rule: 'V9', detail: 'uninstall.paths[' + index + ']: unsafe path "' + entry + '"' });
    } else if (entry.includes('*') || entry.includes('?')) {
      issues.push({
        rule: 'V9',
        detail: 'uninstall.paths[' + index + ']: wildcards are not supported ("' + entry + '")',
      });
    }
  });
  const purgePaths = asStringArray(manifest.purge?.paths);
  purgePaths.forEach((entry, index) => {
    if (isUnsafePath(entry)) {
      issues.push({ rule: 'V9', detail: 'purge.paths[' + index + ']: unsafe path "' + entry + '"' });
    } else if (entry.includes('*') || entry.includes('?')) {
      issues.push({
        rule: 'V9',
        detail: 'purge.paths[' + index + ']: wildcards are not supported ("' + entry + '")',
      });
    }
  });

  if (opts.phase === 'install') {
    artifacts.forEach((artifact, index) => {
      if (artifact.type === 'pkg') {
        issues.push({
          rule: 'V10',
          detail: 'artifacts[' + index + ']: pkg artifacts are not supported in P0',
        });
      }
      const archs = Array.isArray(artifact.arch) ? artifact.arch : asStringArray(manifest.os?.arch);
      if (opts.hostArch && archs.length > 0 && !archs.includes(opts.hostArch) && !archs.includes('universal')) {
        issues.push({
          rule: 'V11',
          detail: 'artifacts[' + index + ']: no artifact for architecture ' + opts.hostArch,
        });
      }
    });
    if (opts.osVersion && typeof manifest.os?.min === 'string' && manifest.os.min.trim() !== '') {
      if (compareVersions(manifest.os.min, opts.osVersion) > 0) {
        issues.push({
          rule: 'V12',
          detail: 'os.min ' + manifest.os.min + ' is newer than host macOS ' + opts.osVersion,
        });
      }
    }
  }

  return issues;
}

/** Schema (V2) plus semantic rules; returns [] for a valid manifest. */
export function checkManifest(value: unknown, opts: ManifestCheckOptions = {}): ManifestIssue[] {
  const schemaIssues = validateAgainstSchema(value, manifestSchema);
  const v2: ManifestIssue[] = schemaIssues.map((issue) => ({
    rule: 'V2',
    detail: issue.path === '$' ? issue.message : issue.path + ': ' + issue.message,
  }));
  if (v2.length > 0) return v2;
  return checkManifestRules(value, opts);
}

function describeIssue(issue: ManifestIssue): string {
  return issue.rule + ' ' + issue.detail;
}

/** Build the canonical MupError for a rejected manifest. */
export function manifestError(id: string, issues: ManifestIssue[], filePath?: string): MupError {
  const first = issues[0];
  const extra = issues.slice(1).map(describeIssue);
  const error = new MupError(exitCodeForRule(first.rule), 'invalid manifest ' + id + ': ' + describeIssue(first), {
    reason: filePath ? 'file: ' + filePath + (extra.length > 0 ? '; also: ' + extra.join('; ') : '') : extra.join('; ') || undefined,
    hint: 'fix the manifest; see docs/repo-design.md for the validation rules',
  }) as ManifestError;
  // Structured tags: the command layer maps exit codes from these, never by
  // substring-matching the message (a package name could contain "V8").
  error.rule = first.rule;
  error.issues = issues;
  return error;
}

/**
 * Read, parse (V1) and validate a manifest file. Throws MupError on the first
 * class of failure, carrying every issue in .reason.
 */
export function loadManifest(filePath: string, opts: Omit<ManifestCheckOptions, 'manifestPath'> = {}): Manifest {
  const checkOpts: ManifestCheckOptions = { ...opts, manifestPath: filePath };
  if (!existsSync(filePath)) {
    throw new MupError(EXIT.RUNTIME, 'manifest not found: ' + filePath, {
      reason: 'the source index references a manifest that does not exist',
      hint: 'run "mup repo update" to refresh the source index',
    });
  }
  const text = readFileSync(filePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new MupError(EXIT.RUNTIME, 'invalid manifest ' + idOf(null, checkOpts) + ': V1 ' + (err as Error).message, {
      reason: 'file: ' + filePath,
      hint: 'the manifest must be valid JSON; see docs/repo-design.md',
    });
  }
  const issues = checkManifest(parsed, checkOpts);
  if (issues.length > 0) {
    throw manifestError(idOf(parsed, checkOpts), issues, filePath);
  }
  return parsed as Manifest;
}

/** Convenience predicate used by repo indexing. */
export function isValidManifest(value: unknown, opts: ManifestCheckOptions = {}): boolean {
  return checkManifest(value, opts).length === 0;
}
