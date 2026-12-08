/**
 * <id>[@<version>] command arguments (install/upgrade).
 *
 * "pkg@latest" means the same as "pkg": no version was requested, so the
 * package is not pinned. Everything that cannot be read as an id plus an
 * optional version is a usage error (2), not a "not found" (3).
 */

import { EXIT, MupError } from './errors.js';
import { VERSION_PATTERN } from './version.js';

export interface PackageSpec {
  id: string;
  /** Undefined when no version (or @latest) was given. */
  version?: string;
}

function invalid(raw: string, why: string): MupError {
  return new MupError(EXIT.USAGE, 'invalid package spec "' + raw + '": ' + why, {
    reason: 'a package argument is <package> or <package>@<version>',
    hint: 'use "<package>" or "<package>@<version>", for example "mup install hello@1.2.3"',
  });
}

export function parsePackageSpec(raw: string): PackageSpec {
  if (raw === '') throw invalid(raw, 'the package name is empty');
  if (raw.startsWith('@')) throw invalid(raw, 'the package name is empty before "@"');
  const at = raw.indexOf('@');
  if (at === -1) return { id: raw };
  if (raw.indexOf('@', at + 1) !== -1) throw invalid(raw, 'only one "@" is allowed');
  const id = raw.slice(0, at);
  const version = raw.slice(at + 1);
  if (id === '') throw invalid(raw, 'the package name is empty before "@"');
  if (version === '') throw invalid(raw, 'the version after "@" is empty');
  if (version === 'latest') return { id };
  if (!VERSION_PATTERN.test(version)) throw invalid(raw, '"' + version + '" is not a valid version');
  return { id, version };
}
