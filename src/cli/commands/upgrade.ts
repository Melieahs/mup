/**
 * mup upgrade (cli-spec 2.2): replace installed packages with the index
 * version.
 *
 * The version on disk wins over the installed record: a user may have updated
 * the app by hand, so the decision compares the index version with the bundle
 * version. Every package is backed up before the replace (D4) and a failed
 * replace restores both the .app and the installed record. A Team ID change
 * blocks that package unless --allow-signature-change is passed.
 */

import { existsSync } from 'node:fs';
import type { Artifact, InstalledRecord, Manifest, SignatureInfo } from '../../types.js';
import { EXIT, MupError, isMupError } from '../../core/errors.js';
import { allowInsecureHttp, loadConfig } from '../../core/config.js';
import { homeDir, rootPaths } from '../../core/paths.js';
import {
  getInstalled,
  installedIds,
  loadState,
  saveState,
  setInstalled,
} from '../../core/state.js';
import { compareVersions, isValidVersion } from '../../core/version.js';
import { parsePackageSpec, type PackageSpec } from '../../core/package-spec.js';
import { loadManifest } from '../../core/manifest.js';
import { acquireLock } from '../../core/lock.js';
import { installPackage } from '../../platform/install.js';
import { checkSignature, readBundleInfo, signatureIdentityChanged } from '../../platform/bundle.js';
import { backupApp, pruneBackups, restoreBackup, type BackupEntry } from '../../platform/backup.js';
import { registerApplication } from '../../platform/register.js';

import { hostArch, hostOsVersion } from '../env.js';
import { confirmAction } from '../confirm.js';
import { createProgressReporter } from '../progress.js';
import { hasOption, optionValue } from '../parser.js';
import type { CommandContext, CommandOutcome } from '../types.js';

function isPlainHttpUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'http:';
  } catch {
    return false;
  }
}
import {
  fail,
  loadCandidates,
  resolveManifestPath,
  selectArtifact,
  sourceRootFor,
  targetPaths,
  translateManifestError,
  type FailedPackage,
} from './install.js';

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

interface UpgradePlan {
  id: string;
  /** version on disk before the upgrade */
  from: string;
  /** version the index offers */
  to: string;
  record: InstalledRecord;
  manifest: Manifest;
  artifact: Artifact;
  targetDir: string;
  targetPath: string;
  source: string;
  /** Set when the user asked for one version (upgrade <id>@<version>). */
  requestedVersion?: string;
}

interface SkippedPackage {
  id: string;
  reason: string;
}

interface UpgradedPackage {
  id: string;
  from: string;
  to: string;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface DiskVersion {
  version: string;
  /** disk and record disagree: only shown when the package is actually about to be upgraded */
  note?: string;
  /** missing or unreadable: always shown, whatever the outcome */
  warning?: string;
}

/** The bundle version on disk, falling back to the record. */
function diskVersionOf(id: string, record: InstalledRecord): DiskVersion {
  if (!existsSync(record.path)) {
    return {
      version: record.version,
      warning:
        'warning: ' + id + ' is recorded but missing at ' + record.path + '; using the recorded version ' + record.version,
    };
  }
  const info = readBundleInfo(record.path);
  if (info.version === undefined) {
    return {
      version: record.version,
      warning: 'warning: could not read the bundle version of ' + id + '; using the recorded version ' + record.version,
    };
  }
  if (info.version !== record.version) {
    return {
      version: info.version,
      note:
        'note: ' + id + ' on disk is ' + info.version + ', the record says ' + record.version + '; using the disk version',
    };
  }
  return { version: info.version };
}

export async function runUpgrade(ctx: CommandContext): Promise<CommandOutcome> {
  const root = ctx.root;
  const config = loadConfig(root).config;
  const configAllowHttp = allowInsecureHttp(config);
  const repoFilter = optionValue(ctx.args, 'repo');
  const noBackup = hasOption(ctx.args, 'no-backup');
  const allowSignatureChange = hasOption(ctx.args, 'allow-signature-change');
  const candidates = loadCandidates(ctx, repoFilter);
  let state = loadState(root);
  const home = homeDir();
  const arch = hostArch();
  const osVersion = hostOsVersion();
  const requested = ctx.args.positionals.map((raw) => parsePackageSpec(raw));
  const specs: PackageSpec[] =
    requested.length > 0 ? requested : installedIds(state).map((id) => ({ id }));

  const plans: UpgradePlan[] = [];
  const skipped: SkippedPackage[] = [];
  const failed: FailedPackage[] = [];
  const lines: string[] = [];
  const stderrLines: string[] = [];

  for (const spec of specs) {
    const id = spec.id;
    const record = getInstalled(state, id);
    if (record === undefined) {
      failed.push(
        fail(id, EXIT.NOT_FOUND, 'package "' + id + '" is not installed', 'run "mup list" to see installed packages'),
      );
      continue;
    }
    const candidate = candidates.get(id);
    if (candidate === undefined) {
      if (spec.version !== undefined) {
        failed.push(
          fail(
            id,
            EXIT.NOT_FOUND,
            'package "' + id + '" is not in the package index',
            'run "mup update" and then "mup search ' + id + '"',
          ),
        );
        continue;
      }
      skipped.push({ id, reason: 'not in the package index' });
      continue;
    }
    if (record.hold === true && spec.version === undefined) {
      // A pin skips automatic upgrades but names the pinned version; a plain
      // hold keeps the original wording.
      const reason =
        record.requestedVersion !== undefined
          ? 'pinned at ' + record.requestedVersion + ' (run "mup unhold ' + id + '" to allow upgrades)'
          : 'held at ' + record.version + ' (run "mup unhold ' + id + '" to allow upgrades)';
      skipped.push({ id, reason });
      continue;
    }
    const disk = diskVersionOf(id, record);
    if (disk.warning !== undefined) stderrLines.push(disk.warning);
    if (spec.version === undefined && compareVersions(candidate.version, disk.version) <= 0) {
      skipped.push({ id, reason: 'already at ' + disk.version });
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
        failed.push(fail(id, translated.code, translated.message));
      } else {
        failed.push(fail(id, EXIT.RUNTIME, messageOf(err)));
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
    const strategy = manifest.update?.strategy;
    if (strategy === 'self') {
      skipped.push({ id, reason: 'the application updates itself (update.strategy: self)' });
      continue;
    }
    if (strategy === 'disabled') {
      skipped.push({ id, reason: 'updates are disabled for this package (update.strategy: disabled)' });
      continue;
    }
    // A self/disabled package never gets compared against the disk version in
    // the report, so its version-mismatch note would only add noise.
    if (disk.note !== undefined) stderrLines.push(disk.note);
    if (spec.version !== undefined && compareVersions(manifest.version, disk.version) === 0) {
      // Already running the requested version: just remember the pin.
      if (ctx.dryRun) {
        skipped.push({ id, reason: 'would pin at ' + manifest.version });
      } else {
        const pinned: InstalledRecord = { ...record, hold: true, requestedVersion: manifest.version };
        state = setInstalled(state, id, pinned);
        saveState(state, root);
        skipped.push({ id, reason: 'pinned at ' + manifest.version });
      }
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
      else failed.push(fail(id, EXIT.RUNTIME, messageOf(err)));
      continue;
    }
    // from/to become the backup directory name (backups/<id>/<version>), and
    // the disk version comes from an Info.plist that can be forged: reject an
    // unsafe version before any backup, download or replace happens.
    if (!isValidVersion(disk.version) || !isValidVersion(manifest.version)) {
      failed.push(
        fail(
          id,
          EXIT.RUNTIME,
          'refusing to upgrade ' + id + ': unsafe version ' + JSON.stringify(disk.version) + ' -> ' + JSON.stringify(manifest.version),
          'a version is used as a directory name; fix the bundle on disk or the manifest',
        ),
      );
      continue;
    }
    plans.push({
      id,
      from: disk.version,
      to: manifest.version,
      record,
      manifest,
      artifact,
      targetDir,
      targetPath,
      source: candidate.source,
      ...(spec.version !== undefined ? { requestedVersion: spec.version } : {}),
    });
  }

  lines.push('Calculating upgrade... Done');
  for (const item of skipped) {
    // "already at X" is the normal, expected outcome for most packages: one
    // summary line is enough unless the user asked for details with -v.
    if (!ctx.verbose && item.reason.startsWith('already at ')) continue;
    stderrLines.push('note: ' + item.id + ': ' + item.reason);
  }
  const alreadyAt = skipped.filter((item) => item.reason.startsWith('already at '));
  if (!ctx.verbose && alreadyAt.length > 0) {
    stderrLines.push(
      'note: ' + alreadyAt.length + ' package(s) already at the latest version (rerun with -v to list them)',
    );
  }

  const finish = (exitCode: number, upgraded: UpgradedPackage[], dryRun: boolean): CommandOutcome => {
    for (const item of failed) {
      stderrLines.push('error: ' + item.message);
      if (item.hint !== undefined) stderrLines.push('  hint: ' + item.hint);
    }
    return {
      data: {
        json: {
          upgraded,
          skipped,
          failed,
          ...(dryRun ? { dryRun: true } : {}),
        },
        lines,
        stderrLines,
      },
      exitCode,
    };
  };

  if (plans.length === 0) {
    // Nothing was upgraded: when something failed, say so instead of printing
    // the success summary (t25 F7) so a failed run never reads as success.
    lines.push(
      failed.length === 0
        ? '0 upgraded, 0 newly installed, 0 to remove.'
        : '0 upgraded, ' + failed.length + ' failed.',
    );
    return finish(failed.length > 0 ? failed[0].code : EXIT.OK, [], ctx.dryRun);
  }

  if (ctx.dryRun) {
    for (const plan of plans) lines.push('Would upgrade ' + plan.id + ' (' + plan.from + ' -> ' + plan.to + ')');
    lines.push('Dry run: nothing was changed.');
    return finish(failed.length > 0 ? failed[0].code : EXIT.OK, [], true);
  }

  lines.push('The following packages will be upgraded:');
  for (const plan of plans) lines.push('  ' + plan.id.padEnd(12) + plan.from + ' -> ' + plan.to);

  const insecurePlans = plans.filter((plan) => isPlainHttpUrl(plan.artifact.url));
  let prompt =
    'The following packages will be upgraded: ' + plans.map((plan) => plan.id + ' (' + plan.from + ' -> ' + plan.to + ')').join(', ');
  if (insecurePlans.length > 0) {
    prompt +=
      '\nNote: these artifacts are downloaded over plain HTTP (sha256 is still verified):\n' +
      insecurePlans.map((plan) => '  ' + plan.id + ' ' + plan.artifact.url).join('\n');
  }
  const proceed = confirmAction({ yes: ctx.yes, json: ctx.json, question: prompt });
  if (!proceed) {
    throw new MupError(EXIT.CANCELLED, 'Aborted.', { hint: 'pass -y to assume yes' });
  }
  // Yes at the prompt (or -y/--json) is the opt-in for plain HTTP artifacts.
  const allowHttpNow = configAllowHttp || insecurePlans.length > 0;
  for (const plan of insecurePlans) {
    stderrLines.push(
      'warning: ' +
        plan.id +
        ' downloads over plain HTTP (' +
        (configAllowHttp ? 'allowed by config security.allowInsecureHttp' : 'confirmed at upgrade time') +
        '); integrity is still checked against the manifest sha256',
    );
  }

  const upgraded: UpgradedPackage[] = [];
  const lock = acquireLock('upgrade', root);
  try {
    for (const plan of plans) {
      const progress = createProgressReporter({
        id: plan.id,
        enabled: Boolean(process.stderr.isTTY) && !ctx.json && !ctx.quiet,
        stream: process.stderr,
      });
      lines.push('Upgrading ' + plan.id + ' (' + plan.from + ' -> ' + plan.to + ')...');
      let backup: BackupEntry | null = null;
      if (!noBackup) {
        try {
          backup = backupApp({ root, id: plan.id, version: plan.from, appPath: plan.record.path });
        } catch (err) {
          // Without a backup the replace could destroy the working app, so a
          // failed backup aborts this package before anything is touched.
          progress.finish();
          failed.push(fail(plan.id, isMupError(err) ? err.code : EXIT.VERIFY, messageOf(err)));
          continue;
        }
      }
      const before: SignatureInfo | undefined = existsSync(plan.record.path)
        ? checkSignature(plan.record.path)
        : plan.record.signature;
      try {
        const outcome = await installPackage({
          id: plan.id,
          version: plan.to,
          source: plan.source,
          manifest: plan.manifest,
          artifact: plan.artifact,
          artifactIndex: 0,
          targetDir: plan.targetDir,
          targetPath: plan.targetPath,
          home,
          root,
          force: true,
          ...(plan.requestedVersion !== undefined
            ? { hold: true, requestedVersion: plan.requestedVersion }
            : {}),
          allowInsecureHttp: allowHttpNow,
          onProgress: (event) => progress.event(event),
        });
        progress.finish();
        if (!allowSignatureChange && signatureIdentityChanged(before, outcome.signature)) {
          // The replace already happened, so put the old app and record back.
          saveState(setInstalled(loadState(root), plan.id, plan.record));
          if (backup === null) {
            stderrLines.push('warning: ' + plan.id + ' has no backup (--no-backup); restore the old version manually');
          } else {
            try {
              restoreBackup(backup, plan.targetPath);
            } catch (restoreErr) {
              stderrLines.push(
                'warning: could not restore ' + plan.id + ' from ' + backup.appPath + ': ' + messageOf(restoreErr),
              );
              stderrLines.push(
                '  restore it manually with: ditto ' + shellQuote(backup.appPath) + ' ' + shellQuote(plan.targetPath),
              );
            }
          }
          failed.push(
            fail(
              plan.id,
              EXIT.UNSUPPORTED,
              'signature identity changed for ' + plan.id + ': ' + (before?.teamId ?? 'unknown') + ' -> ' + (outcome.signature?.teamId ?? 'unknown'),
              'rerun with --allow-signature-change to accept the new publisher',
            ),
          );
          continue;
        }
        upgraded.push({ id: plan.id, from: plan.from, to: plan.to });
        if (plan.requestedVersion !== undefined) {
          stderrLines.push(
            'note: ' + plan.id + ' is pinned at ' + plan.to + ' (run "mup unhold ' + plan.id + '" to allow automatic upgrades)',
          );
        }
        const registration = registerApplication(outcome.path);
        if (registration.menuBarOnly) {
          stderrLines.push(
            'note: ' + plan.id + ' is a menu-bar app (LSUIElement); it has no Dock or Launchpad icon. Open it from the menu bar or run: open ' + shellQuote(outcome.path),
          );
        } else if (!registration.registered) {
          stderrLines.push('warning: could not register ' + plan.id + ' with Launch Services; open ' + shellQuote(outcome.path) + ' once to refresh');
        }
        for (const warning of outcome.warnings) stderrLines.push('warning: ' + warning);
        if (backup !== null) {
          pruneBackups(root, plan.id, [plan.from]);
          // planBackupPrune keeps only the installed version, so this copy of
          // the previous version is intentionally short-lived: say so instead
          // of letting autoremove surprise the user (t26 finding 9).
          stderrLines.push(
            'note: the backup of ' + plan.id + ' ' + plan.from + ' is kept at ' + backup.appPath + '; "mup autoremove" deletes it once ' + plan.to + ' is installed',
          );
        }
      } catch (err) {
        progress.finish();
        saveState(setInstalled(loadState(root), plan.id, plan.record));
        if (backup === null) {
          stderrLines.push(
            'warning: ' + plan.id + ' has no backup (--no-backup); ' + plan.targetPath + ' may be missing',
          );
        } else {
          try {
            restoreBackup(backup, plan.targetPath);
            stderrLines.push('warning: restored the previous version of ' + plan.id + ' (' + plan.from + ')');
          } catch (restoreErr) {
            stderrLines.push(
              'warning: could not restore ' + plan.id + ' from ' + backup.appPath + ': ' + messageOf(restoreErr),
            );
            stderrLines.push(
              '  restore it manually with: ditto ' + shellQuote(backup.appPath) + ' ' + shellQuote(plan.targetPath),
            );
          }
        }
        if (isMupError(err)) failed.push(fail(plan.id, err.code, err.message));
        else failed.push(fail(plan.id, EXIT.RUNTIME, messageOf(err)));
      }
    }
  } finally {
    lock.release();
  }

  if (failed.length === 0) {
    lines.push(upgraded.length + ' upgraded, 0 newly installed, 0 to remove.');
  } else {
    // A failed package must be visible in the summary, not hidden behind a
    // "N upgraded" line that suggests a clean run (t25 F7).
    lines.push(upgraded.length + ' upgraded, ' + failed.length + ' failed.');
  }
  const exitCode = failed.length === 0 ? EXIT.OK : upgraded.length > 0 ? EXIT.PARTIAL : failed[0].code;
  return finish(exitCode, upgraded, false);
}
