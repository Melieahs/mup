import { copyApp } from './fsx.js';
import { unpackDmg, unpackIso } from './dmg.js';
import { sniffContainer } from './sniff.js';
import { unpackTar } from './tar.js';
import { unpackZip } from './zip.js';
import type { Artifact } from '../types.js';
import { EXIT, MupError } from '../core/errors.js';
import path from 'node:path';

export interface UnpackedArtifact {
  appPath: string;
  warnings: string[];
}

/**
 * Unpack an artifact into workDir and return the staged .app path.
 * P0 supports zip, dmg and tar (t40); a bare .app (file:// directory) is
 * staged by copy. pkg is explicitly unsupported (7).
 */
export function unpackArtifact(artifact: Artifact, archivePath: string, workDir: string): UnpackedArtifact {
  if (artifact.format !== 'app') assertContainerMatches(artifact.format, archivePath);
  switch (artifact.format) {
    case 'zip':
      return { appPath: unpackZip(archivePath, workDir), warnings: [] };
    case 'tar':
      return { appPath: unpackTar(archivePath, workDir), warnings: [] };
    case 'dmg':
      return unpackDmg(archivePath, workDir);
    case 'iso':
      return unpackIso(archivePath, workDir);
    case 'app': {
      const staged = path.join(workDir, path.basename(archivePath));
      copyApp(archivePath, staged);
      return { appPath: staged, warnings: [] };
    }
    default:
      throw new MupError(EXIT.UNSUPPORTED, 'unsupported artifact format: ' + artifact.format, {
        reason: 'mup installs zip, dmg, tar and iso artifacts (and bare .app directories); pkg is out of scope',
      });
  }
}

/**
 * Fail before spawning ditto/hdiutil when the bytes on disk are a different
 * container than the manifest declares. A wrong artifact.format previously
 * surfaced as "failed to unpack <file>.zip" even though the file was a dmg.
 */
function assertContainerMatches(format: string, archivePath: string): void {
  const actual = sniffContainer(archivePath);
  if (actual === null || actual === format) return;
  const article = actual === 'iso' ? 'an' : 'a';
  throw new MupError(EXIT.VERIFY, 'artifact format mismatch: manifest declares ' + format + ' but the downloaded file is ' + article + ' ' + actual, {
    reason: path.basename(archivePath) + ' starts like ' + article + ' ' + actual + ' container',
    hint: 'regenerate the manifest with format ' + actual + ' (mup-gen infers it from the URL extension)',
  });
}

export { unpackDmg, unpackIso } from './dmg.js';
export { unpackTar } from './tar.js';
export { unpackZip } from './zip.js';
