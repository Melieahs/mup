import { createHash } from 'node:crypto';
import { EXIT } from '../core/errors.js';
import { ID_PATTERN } from '../core/id.js';

/** Normalize an arbitrary base string into a schema-valid manifest id. */
export function normalizeId(base: string): string {
  let id = base.toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/-+/g, '-');
  id = id.replace(/^[-.]+/, '').replace(/[-.]+$/, '');
  if (id.length === 0) return '';
  if (!/^[a-z0-9]/.test(id)) id = 'p-' + id;
  if (id.length > 64) {
    const prefix = id.slice(0, 55).replace(/[-.]+$/, '');
    const hash = createHash('sha256').update(base).digest('hex').slice(0, 8);
    id = prefix + '-' + hash;
  }
  return id;
}

/** Derive the id from the repository name only (owner is never prefixed). */
export function githubId(repo: string): string {
  return normalizeId(repo);
}

export function appId(appPath: string): string {
  const name = appPath.split('/').pop() ?? '';
  const base = name.replace(/\.app$/i, '');
  const id = normalizeId(base);
  if (id.length === 0) {
    const err = new Error('cannot derive a package id from ' + name + '; pass --id');
    (err as Error & { code?: number }).code = EXIT.RUNTIME;
    throw err;
  }
  return id;
}

export function assertId(id: string): string {
  if (!ID_PATTERN.test(id)) {
    const err = new Error('invalid package id "' + id + '"');
    (err as Error & { code?: number }).code = EXIT.USAGE;
    throw err;
  }
  return id;
}
