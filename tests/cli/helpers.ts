import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const ENTRY = path.join(PROJECT_ROOT, 'dist', 'index.js');
export const ARTIFACTS = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'artifacts');
export const FIXTURE_REPO = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'repo');

export function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export interface CliSandbox {
  home: string;
  root: string;
  installDir: string;
  env: NodeJS.ProcessEnv;
  cleanup(): void;
}

export function cliSandbox(): CliSandbox {
  const home = mkdtempSync(path.join(tmpdir(), 'mup-cli-home-'));
  const root = path.join(home, '.mup');
  const installDir = path.join(home, 'Applications');
  return {
    home,
    root,
    installDir,
    env: {
      HOME: home,
      MUP_ROOT: root,
      PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: process.env.TMPDIR ?? tmpdir(),
      LANG: 'en_US.UTF-8',
      NO_COLOR: '1',
    },
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  json: unknown;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  input?: string;
  cwd?: string;
}

export function runMup(args: string[], options: RunOptions = {}): RunResult {
  const result = spawnSync(process.execPath, [ENTRY, ...args], {
    env: options.env ?? process.env,
    input: options.input,
    encoding: 'utf8',
    cwd: options.cwd ?? PROJECT_ROOT,
    timeout: 60000,
  });
  let parsed: unknown = null;
  const text = result.stdout ?? '';
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = null;
    }
  }
  return {
    status: result.status,
    stdout: text,
    stderr: result.stderr ?? '',
    json: parsed,
  };
}

export interface NativeRepoOptions {
  id?: string;
  version?: string;
  bundleName?: string;
  /** relative artifact file placed inside the repository root */
  artifactName?: string;
  artifactType?: string;
}

export interface NativeRepo {
  sourcePath: string;
  indexPath: string;
  manifestPath: string;
  artifactPath: string;
  cleanup(): void;
}

/** Build a throwaway native repository whose artifact is a file:// URL inside it. */
export function makeNativeRepo(options: NativeRepoOptions = {}): NativeRepo {
  const id = options.id ?? 'hello-cli';
  const version = options.version ?? '1.0.0';
  const bundleName = options.bundleName ?? 'Hello.app';
  const artifactName = options.artifactName ?? 'artifacts/hello-1.0.0.zip';
  const sourcePath = mkdtempSync(path.join(tmpdir(), 'mup-cli-repo-'));
  mkdirSync(path.join(sourcePath, path.dirname(artifactName)), { recursive: true });
  mkdirSync(path.join(sourcePath, 'manifests'), { recursive: true });
  const artifactPath = path.join(sourcePath, artifactName);
  copyFileSync(path.join(ARTIFACTS, 'hello-1.0.0.zip'), artifactPath);

  const artifact: Record<string, unknown> = {
    type: options.artifactType ?? 'app',
    format: 'zip',
    url: pathToFileURL(artifactPath).href,
    sha256: sha256File(artifactPath),
    bundleName,
    bundleId: 'com.example.hello',
    install: { scope: 'user', dir: '~/Applications' },
  };
  if (options.artifactType === 'pkg') {
    delete artifact.bundleName;
  }
  const manifest = {
    schemaVersion: 1,
    id,
    name: 'Hello CLI',
    version,
    description: 'Temporary CLI fixture package',
    artifacts: [artifact],
  };
  const manifestPath = path.join(sourcePath, 'manifests', id + '.json');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + String.fromCharCode(10));
  const index = {
    schemaVersion: 1,
    packages: [{ id, name: 'Hello CLI', version, manifest: 'manifests/' + id + '.json' }],
  };
  const indexPath = path.join(sourcePath, 'index.json');
  writeFileSync(indexPath, JSON.stringify(index, null, 2) + String.fromCharCode(10));
  return {
    sourcePath,
    indexPath,
    manifestPath,
    artifactPath,
    cleanup: () => rmSync(sourcePath, { recursive: true, force: true }),
  };
}
