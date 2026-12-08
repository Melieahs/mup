import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MupError } from '../core/errors.js';
import { copyApp, ensureDir, findApps, isDirectory } from '../platform/fsx.js';
import type { Arch } from '../types.js';
import type { InspectedBundle, RunFn } from './types.js';

function readKey(run: RunFn, plist: string, key: string): string | undefined {
  const result = run('plutil', ['-extract', key, 'raw', '-o', '-', plist], { timeoutMs: 15_000 });
  if (!result.ok) return undefined;
  const value = result.stdout.trim();
  return value.length === 0 ? undefined : value;
}

function readBoolean(run: RunFn, plist: string, key: string): boolean {
  const value = readKey(run, plist, key);
  return value === 'true' || value === '1' || value === 'YES';
}

export function normalizeArchs(output: string): Arch[] {
  const tokens = output.toLowerCase().split(/[^a-z0-9_]+/).filter((token) => token.length > 0);
  const arm = tokens.some((token) => token === 'arm64' || token === 'arm64e');
  const x86 = tokens.some((token) => token === 'x86_64' || token === 'i386');
  if (arm && x86) return ['universal'];
  if (arm) return ['arm64'];
  if (x86) return ['x86_64'];
  throw new MupError(7, 'cannot determine the bundle architecture', {
    reason: output.trim().length > 0 ? output.trim() : 'lipo reported no architectures',
  });
}

export function readLipoArchs(executable: string, run: RunFn): Arch[] {
  const result = run('lipo', ['-archs', executable], { timeoutMs: 30_000 });
  if (!result.ok) {
    throw new MupError(7, 'cannot inspect the Mach-O architecture with lipo', {
      reason: result.errorMessage ?? result.stderr.trim() ?? 'lipo failed',
    });
  }
  return normalizeArchs(result.stdout);
}

export function assertArchMatches(measured: Arch[], requested: Arch, explicit: boolean): void {
  if (!explicit) return;
  const ok = requested === 'universal'
    ? measured.includes('universal')
    : measured.includes(requested) || measured.includes('universal');
  if (!ok) {
    throw new MupError(7, 'architecture mismatch: --arch ' + requested + ' but lipo reported ' + measured.join(', '), {
      hint: 'drop --arch or pick an asset that supports the requested architecture',
    });
  }
}

export function inspectBundle(appPath: string, run: RunFn): InspectedBundle {
  if (!isDirectory(appPath) || !appPath.toLowerCase().endsWith('.app')) {
    throw new MupError(2, 'not a .app bundle: ' + appPath);
  }
  const plist = join(appPath, 'Contents', 'Info.plist');
  if (!existsSync(plist)) {
    throw new MupError(1, 'cannot read Info.plist for ' + appPath, {
      hint: 'the bundle is incomplete or is not a macOS application',
    });
  }
  const bundleId = readKey(run, plist, 'CFBundleIdentifier');
  const displayName = readKey(run, plist, 'CFBundleDisplayName');
  const name = readKey(run, plist, 'CFBundleName');
  const shortVersion = readKey(run, plist, 'CFBundleShortVersionString');
  const bundleVersion = readKey(run, plist, 'CFBundleVersion');
  const minOs = readKey(run, plist, 'LSMinimumSystemVersion');
  const executableName = readKey(run, plist, 'CFBundleExecutable')
    ?? basename(appPath).replace(/\.app$/i, '');
  const executable = join(appPath, 'Contents', 'MacOS', executableName);
  const archs = readLipoArchs(executable, run);
  const feed = readKey(run, plist, 'SUFeedURL');
  const sparkle = feed !== undefined || existsSync(join(appPath, 'Contents', 'Frameworks', 'Sparkle.framework'));
  return {
    appPath,
    bundleId,
    displayName,
    bundleName: basename(appPath),
    shortVersion,
    bundleVersion,
    minOs,
    executable,
    uiElement: readBoolean(run, plist, 'LSUIElement'),
    archs,
    sparkle,
  };
}

function chooseApp(apps: string[], label: string): string {
  if (apps.length === 0) {
    throw new MupError(7, 'asset contains no .app bundle', { reason: label });
  }
  if (apps.length > 1) {
    throw new MupError(7, 'asset contains multiple .app bundles: ' + apps.map((app) => basename(app)).join(', '), {
      hint: 'inspect the bundle with "mup-gen app <path> --url <https-url>" instead',
    });
  }
  return apps[0];
}

export function inspectArchive(archive: string, format: 'dmg' | 'zip' | 'tar' | 'iso', workDir: string, run: RunFn): InspectedBundle {
  ensureDir(workDir);
  if (format === 'dmg' || format === 'iso') {
    const mount = join(workDir, 'mnt');
    ensureDir(mount);
    const attach = run('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, archive], { timeoutMs: 120_000 });
    if (!attach.ok) {
      throw new MupError(4, 'failed to mount ' + format, {
        reason: attach.errorMessage ?? attach.stderr.trim() ?? 'hdiutil attach failed',
      });
    }
    try {
      const app = chooseApp(findApps(mount, 2), archive);
      const copied = join(workDir, basename(app));
      copyApp(app, copied);
      return inspectBundle(copied, run);
    } finally {
      const detach = run('hdiutil', ['detach', mount, '-force'], { timeoutMs: 120_000 });
      if (!detach.ok) {
        throw new MupError(4, 'failed to detach ' + format + ' mount ' + mount, {
          reason: detach.errorMessage ?? detach.stderr.trim() ?? 'hdiutil detach failed',
        });
      }
    }
  }
  const unpacked = join(workDir, 'unpacked');
  ensureDir(unpacked);
  const result = format === 'zip'
    ? run('ditto', ['-x', '-k', archive, unpacked], { timeoutMs: 120_000 })
    : run('tar', ['-xzf', archive, '-C', unpacked], { timeoutMs: 120_000 });
  if (!result.ok) {
    throw new MupError(4, 'failed to unpack ' + format + ' artifact', {
      reason: result.errorMessage ?? result.stderr.trim() ?? 'unpack command failed',
    });
  }
  const app = chooseApp(findApps(unpacked, 2), archive);
  return inspectBundle(app, run);
}

export function hostMacOsVersion(run: RunFn): string | undefined {
  const result = run('sw_vers', ['-productVersion'], { timeoutMs: 10_000 });
  if (!result.ok) return undefined;
  const value = result.stdout.trim();
  return value.length > 0 ? value : undefined;
}

export function majorOsVersion(value: string): string | undefined {
  const match = value.match(/^([0-9]+)/);
  return match === null ? undefined : match[1];
}
