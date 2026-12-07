import { copyApp } from './fsx.js';
import { unpackDmg } from './dmg.js';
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
  switch (artifact.format) {
    case 'zip':
      return { appPath: unpackZip(archivePath, workDir), warnings: [] };
    case 'tar':
      return { appPath: unpackTar(archivePath, workDir), warnings: [] };
    case 'dmg':
      return unpackDmg(archivePath, workDir);
    case 'app': {
      const staged = path.join(workDir, path.basename(archivePath));
      copyApp(archivePath, staged);
      return { appPath: staged, warnings: [] };
    }
    default:
      throw new MupError(EXIT.UNSUPPORTED, 'unsupported artifact format: ' + artifact.format, {
        reason: 'P0 installs zip, dmg and tar artifacts (and bare .app directories); pkg is out of scope',
      });
  }
}

export { unpackDmg } from './dmg.js';
export { unpackTar } from './tar.js';
export { unpackZip } from './zip.js';
