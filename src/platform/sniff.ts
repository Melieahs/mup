import { closeSync, openSync, readSync, statSync } from 'node:fs';

export type ContainerKind = 'zip' | 'dmg' | 'tar' | 'pkg' | 'iso';

const TRAILER_BYTES = 512;
/** Byte offset of the ISO 9660 / UDF volume recognition area (sector 16). */
const VOLUME_DESCRIPTOR_OFFSET = 32768;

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
    if (size >= VOLUME_DESCRIPTOR_OFFSET + 8 && looksLikeOpticalImage(fd)) return 'iso';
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

/**
 * ISO 9660 puts "CD001" at offset 32769 of the primary volume descriptor;
 * UDF-only images carry a volume recognition sequence ("BEA01"/"NSR02"/"NSR03")
 * starting at 32768. Resource sites ship both plain ISO 9660 and UDF/bridge
 * images, so accept either. The descriptor is read directly (not via the
 * already-read head buffer) because it sits far past the first 512 bytes.
 */
function looksLikeOpticalImage(fd: number): boolean {
  const descriptor = Buffer.alloc(8);
  const read = readSync(fd, descriptor, 0, descriptor.length, VOLUME_DESCRIPTOR_OFFSET);
  if (read < 6) return false;
  if (descriptor.toString('ascii', 1, 6) === 'CD001') return true;
  for (let offset = 0; offset <= 3; offset += 1) {
    const tag = descriptor.toString('ascii', offset, offset + 5);
    if (tag === 'BEA01' || tag === 'NSR02' || tag === 'NSR03') return true;
  }
  return false;
}
