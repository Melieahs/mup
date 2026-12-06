import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';
import { EXIT, MupError } from '../core/errors.js';
import { runCmd } from './exec.js';

/** Streaming SHA-256 of a file; used for artifact verification (A9). */
export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

export function pathExists(target: string): boolean {
  return existsSync(target);
}

export function rmRf(target: string): void {
  rmSync(target, { recursive: true, force: true });
}

export function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export function isWritable(target: string): boolean {
  try {
    fs.accessSync(target, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy a .app bundle preserving extended attributes (com.apple.quarantine)
 * and symlinks. ditto is the only P0 copy primitive with that guarantee;
 * fs.cpSync is a fallback for environments without ditto.
 */
export function copyApp(source: string, target: string): void {
  const res = runCmd('ditto', [source, target]);
  if (res.ok) return;
  if (res.status === null) {
    try {
      fs.cpSync(source, target, { recursive: true, preserveTimestamps: true });
      return;
    } catch (err) {
      throw new MupError(EXIT.VERIFY, 'failed to copy ' + source, {
        reason: (err as Error).message,
      });
    }
  }
  throw new MupError(EXIT.VERIFY, 'failed to copy ' + source, {
    reason: (res.stderr || res.stdout || 'ditto exited with ' + String(res.status)).trim(),
  });
}

/** Copy a single file (cache staging for file:// artifacts). */
export function copyFile(source: string, target: string, mode = 0o600): void {
  try {
    fs.copyFileSync(source, target);
    fs.chmodSync(target, mode);
  } catch (err) {
    throw new MupError(EXIT.VERIFY, 'artifact not found for ' + path.basename(source) + ': ' + source, {
      reason: (err as Error).message,
      hint: 'verify the artifact URL in the manifest points at a readable file',
    });
  }
}

/** Top-level *.app bundles inside a directory (non-recursive, hidden skipped). */
export function topLevelApps(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name.endsWith('.app'))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

/** Depth-first search for .app bundles, used on unpacked archives. */
export function findApps(dir: string, maxDepth = 2): string[] {
  const found: string[] = [];
  const walk = (current: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.name.endsWith('.app')) {
        found.push(full);
        continue;
      }
      if (depth < maxDepth) walk(full, depth + 1);
    }
  };
  walk(dir, 1);
  return found.sort();
}
