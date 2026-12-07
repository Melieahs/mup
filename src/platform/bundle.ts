import path from 'node:path';
import { runCmd } from './exec.js';
import type { SignatureInfo } from '../types.js';

export interface BundleInfo {
  bundleId?: string;
  name?: string;
  version?: string;
  executable?: string;
}

function plistValue(plistPath: string, key: string): string | undefined {
  const res = runCmd('plutil', ['-extract', key, 'raw', '-o', '-', plistPath], { timeoutMs: 15_000 });
  if (!res.ok) return undefined;
  const value = res.stdout.trim();
  return value === '' ? undefined : value;
}

/** Read CFBundleIdentifier / CFBundleShortVersionString from an installed .app. */
export function readBundleInfo(appPath: string): BundleInfo {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  return {
    bundleId: plistValue(plist, 'CFBundleIdentifier'),
    name: plistValue(plist, 'CFBundleName'),
    version: plistValue(plist, 'CFBundleShortVersionString'),
    executable: plistValue(plist, 'CFBundleExecutable'),
  };
}

/**
 * True when two signature snapshots name different, non-empty Team IDs.
 * P1 upgrade uses it to refuse a replace that would silently switch the
 * publisher; a missing Team ID on either side never blocks (unsigned or
 * ad-hoc builds have no identity to compare).
 */
export function signatureIdentityChanged(before?: SignatureInfo, after?: SignatureInfo): boolean {
  const previous = before?.teamId ?? '';
  const next = after?.teamId ?? '';
  return previous !== '' && next !== '' && previous !== next;
}

/**
 * Informational signature/notarization check (A10). Never throws: a missing
 * tool is 'skipped', a failing check is 'fail' and only recorded.
 */
export function checkSignature(appPath: string): SignatureInfo {
  const checkedAt = new Date().toISOString();
  const codesign = runCmd('codesign', ['-dv', '--verbose=4', appPath], { timeoutMs: 30_000 });
  const codesignStatus: SignatureInfo['codesign'] =
    codesign.status === null && codesign.errorMessage !== undefined ? 'skipped' : codesign.ok ? 'pass' : 'fail';
  const teamMatch = /TeamIdentifier=(\S+)/.exec(codesign.stderr + '\n' + codesign.stdout);
  const spctl = runCmd('spctl', ['-a', '-vv', appPath], { timeoutMs: 30_000 });
  const spctlStatus: SignatureInfo['spctl'] =
    spctl.status === null && spctl.errorMessage !== undefined ? 'skipped' : spctl.ok ? 'pass' : 'fail';
  return {
    codesign: codesignStatus,
    spctl: spctlStatus,
    ...(teamMatch ? { teamId: teamMatch[1] } : {}),
    checkedAt,
  };
}
