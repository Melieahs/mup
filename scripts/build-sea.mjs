#!/usr/bin/env node
/**
 * Build a standalone macOS single-file binary with Node SEA
 * (Single Executable Application).
 *
 * Pipeline:
 *   1. esbuild bundles the compiled ESM entry (dist/index.js) to one CommonJS file;
 *   2. node --experimental-sea-config turns that bundle into a SEA blob;
 *   3. the blob is injected into a copy of the running node binary with postject;
 *   4. the result is ad-hoc signed (codesign --sign -), because macOS kills an
 *      unsigned binary that has been modified after Node's own signature.
 *
 * The Mach-O segment name is mandatory on macOS: postject's default segment is
 * only correct for some targets, and a wrong segment name makes the binary
 * segfault on launch, so it is passed explicitly here.
 *
 * Usage:
 *   node scripts/build-sea.mjs [--smoke] [--keep-tmp]
 *
 * --smoke runs "<binary> --version" with a minimal environment and fails the
 * build unless it prints the expected mup version. Requires a prior
 * `npm run build` (dist/index.js).
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const TMP = path.join(DIST, 'sea-tmp');

const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const MACHO_SEGMENT = 'NODE_SEA';

const args = process.argv.slice(2);
const smoke = args.includes('--smoke');
const keepTmp = args.includes('--keep-tmp');

function fail(message) {
  process.stderr.write('build-sea: ' + message + '\n');
  process.exit(1);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', ...options });
  if (result.error) fail(command + ' failed to start: ' + result.error.message);
  if (result.status !== 0) fail(command + ' exited with status ' + result.status);
  return result;
}

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const arch = process.arch;
if (process.platform !== 'darwin') {
  fail('only macOS binaries are produced (current platform: ' + process.platform + ')');
}
if (arch !== 'x64' && arch !== 'arm64') fail('unsupported CPU architecture: ' + arch);
if (!existsSync(path.join(DIST, 'index.js'))) fail('dist/index.js is missing; run "npm run build" first');

const outFile = path.join(DIST, 'mup-' + version + '-darwin-' + arch);
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

try {
  // 1. Bundle the compiled entry to a single CommonJS file.
  const esbuild = require('esbuild');
  const bundleFile = path.join(TMP, 'bundle.cjs');
  await esbuild.build({
    entryPoints: [path.join(DIST, 'index.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: bundleFile,
    logLevel: 'warning',
  });
  // esbuild keeps the entry shebang; the SEA main script does not need one.
  const bundled = readFileSync(bundleFile, 'utf8');
  if (bundled.startsWith('#!')) writeFileSync(bundleFile, bundled.slice(bundled.indexOf('\n') + 1));

  // 2. Turn the bundle into a SEA blob.
  const configFile = path.join(TMP, 'sea-config.json');
  const blobFile = path.join(TMP, 'sea-prep.blob');
  writeFileSync(
    configFile,
    JSON.stringify(
      {
        main: bundleFile,
        output: blobFile,
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: true,
      },
      null,
      2,
    ) + '\n',
  );
  run(process.execPath, ['--experimental-sea-config', configFile]);

  // 3. Inject the blob into a copy of the running node binary.
  copyFileSync(process.execPath, outFile);
  // The copied binary still carries Node's signature; strip it before injecting.
  const strip = spawnSync('codesign', ['--remove-signature', outFile], { encoding: 'utf8' });
  if (strip.status !== 0) {
    process.stderr.write('build-sea: note: codesign --remove-signature failed; continuing\n');
  }

  const postjectPkgPath = require.resolve('postject/package.json');
  const postjectPkg = JSON.parse(readFileSync(postjectPkgPath, 'utf8'));
  const postjectBinField = postjectPkg.bin;
  const postjectBin =
    typeof postjectBinField === 'string'
      ? path.join(path.dirname(postjectPkgPath), postjectBinField)
      : path.join(path.dirname(postjectPkgPath), Object.values(postjectBinField)[0]);
  run(process.execPath, [
    postjectBin,
    outFile,
    'NODE_SEA_BLOB',
    blobFile,
    '--sentinel-fuse',
    SEA_FUSE,
    '--macho-segment-name',
    MACHO_SEGMENT,
  ]);

  // 4. Ad-hoc sign: macOS refuses to execute a modified binary without it.
  run('codesign', ['--sign', '-', '--force', outFile]);
  chmodSync(outFile, 0o755);

  const sizeMiB = (statSync(outFile).size / 1024 / 1024).toFixed(1);
  process.stdout.write('Built ' + path.relative(ROOT, outFile) + ' (' + sizeMiB + ' MiB)\n');

  // 5. Optional smoke test: the binary must answer --version on its own.
  if (smoke) {
    const result = spawnSync(outFile, ['--version'], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: path.join(TMP, 'smoke-home'), NO_COLOR: '1' },
      timeout: 60000,
    });
    const stdout = result.stdout ?? '';
    const stderr = result.stderr ?? '';
    if (result.status !== 0) {
      fail('smoke test failed (exit ' + result.status + ')\nstdout:\n' + stdout + '\nstderr:\n' + stderr);
    }
    if (!stdout.includes('mup ' + version)) {
      fail('smoke test: --version did not mention "mup ' + version + '":\n' + stdout);
    }
    process.stdout.write(stdout);
  }
} finally {
  if (!keepTmp) rmSync(TMP, { recursive: true, force: true });
}
