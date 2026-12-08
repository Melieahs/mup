import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Artifact, Manifest } from '../../src/types.js';

export const FIXTURES = fileURLToPath(new URL('../fixtures/artifacts/', import.meta.url));

export function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export interface Sandbox {
  home: string;
  root: string;
  installDir: string;
  target(name: string): string;
  cleanup(): void;
}

export function sandbox(): Sandbox {
  const home = mkdtempSync(path.join(tmpdir(), 'mup-home-'));
  const root = path.join(home, '.mup');
  const installDir = path.join(home, 'Applications');
  return {
    home,
    root,
    installDir,
    target: (name: string) => path.join(installDir, name + '.app'),
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

export function manifestFor(version: string, artifacts: Artifact[]): Manifest {
  return {
    schemaVersion: 1,
    id: 'hello',
    name: 'Hello',
    version,
    artifacts,
  };
}

export function zipArtifact(sha256: string): Artifact {
  return {
    type: 'app',
    format: 'zip',
    url: pathToFileURL(path.join(FIXTURES, 'hello-1.0.0.zip')).href,
    sha256,
    bundleName: 'Hello.app',
    install: { scope: 'user', dir: '~/Applications' },
  };
}

export function isoArtifact(sha256: string): Artifact {
  return {
    type: 'app',
    format: 'iso',
    url: pathToFileURL(path.join(FIXTURES, 'hello-1.0.0.iso')).href,
    sha256,
    bundleName: 'Hello.app',
    install: { scope: 'user', dir: '~/Applications' },
  };
}

export function dmgArtifact(sha256: string): Artifact {
  return {
    type: 'app',
    format: 'dmg',
    url: pathToFileURL(path.join(FIXTURES, 'hello-1.0.0.dmg')).href,
    sha256,
    bundleName: 'Hello.app',
    install: { scope: 'user', dir: '~/Applications' },
  };
}
