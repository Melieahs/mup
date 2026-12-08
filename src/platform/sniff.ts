import { closeSync, openSync, readSync, statSync } from 'node:fs';

export type ContainerKind = 'zip' | 'dmg' | 'tar' | 'pkg';

const TRAILER_BYTES = 512;

/**
 * Identify the on-disk container by magic bytes, independent of the URL or
 * the manifest's declared format. This is what turns a declared-format
 * mistake into a clear error instead of a confusing ditto/hdiutil failure.
 */
export function sniffContainer(file: string): ContainerKind | null {
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(Math.min(TRAILER_BYTES, size));
    if (head.length > 0) readSync(fd, head, 0, head.length, 0);
    if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07)) {
      return 'zip';
    }
    if (head.length >= 4 && head.toString('ascii', 0, 4) === 'xar!') return 'pkg';
    if (head.length >= 262 && head.toString('ascii', 257, 262) === 'ustar') return 'tar';
    if (size >= TRAILER_BYTES) {
      const tail = Buffer.alloc(TRAILER_BYTES);
      readSync(fd, tail, 0, TRAILER_BYTES, size - TRAILER_BYTES);
      if (tail.toString('ascii', 0, 4) === 'koly') return 'dmg';
    }
    return null;
  } finally {
    closeSync(fd);
  }
}
