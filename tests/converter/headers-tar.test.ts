/**
 * t40: url_specs -> artifact.headers and container-based format inference.
 *
 * Covers the three real-shape header fixtures (airbuddy / bilibili /
 * chalk-gui), the url_specs-unknown-key skip, tar containers from the cask
 * container field and from the URL suffix, and the failure reasons that stay
 * explicit when no container can be inferred.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { convertCasks } from '../../src/converter/index.js';
import { USER_AGENT_BROWSER, USER_AGENT_FAKE } from '../../src/converter/constants.js';
import { extractHttpHeaders, inferDownloadFormat, normalizeContainer } from '../../src/converter/map.js';
import type { CaskObject, ConvertOptions, ConvertedPackage } from '../../src/converter/types.js';

const CASK_DIR = path.resolve('tests/fixtures/casks-headers');
const HOME = '/tmp/mup-conv-home';
const NOW = '2026-12-07T09:00:00Z';

function options(overrides: Partial<ConvertOptions> = {}): ConvertOptions {
  return { arch: 'x86_64', macos: 26, now: NOW, home: HOME, ...overrides };
}

function convertToken(token: string): ConvertedPackage {
  const cask = JSON.parse(readFileSync(path.join(CASK_DIR, token + '.json'), 'utf8')) as CaskObject;
  const result = convertCasks([cask], options());
  return result.packages[0] as ConvertedPackage;
}

describe('url_specs headers (t40)', () => {
  it('maps :fake user_agent to the fixed Safari UA (airbuddy)', () => {
    const entry = convertToken('airbuddy');
    expect(entry.status).toBe('ok');
    expect(entry.manifest?.artifacts[0].headers).toEqual({ 'user-agent': USER_AGENT_FAKE });
    expect(entry.manifest?.unsupported.map((f) => f.feature)).not.toContain('url_specs');
  });

  it('passes a concrete referer through (bilibili)', () => {
    const entry = convertToken('bilibili');
    expect(entry.status).toBe('ok');
    expect(entry.manifest?.artifacts[0].headers).toEqual({ referer: 'https://www.bilibili.com' });
  });

  it('maps :browser user_agent to the fixed Chrome UA (chalk-gui)', () => {
    const entry = convertToken('chalk-gui');
    expect(entry.status).toBe('ok');
    expect(entry.manifest?.artifacts[0].headers).toEqual({ 'user-agent': USER_AGENT_BROWSER });
  });

  it('keeps skipping url_specs with unsupported keys and names the key', () => {
    const entry = convertToken('url-specs-unknown');
    expect(entry.status).toBe('skipped');
    expect(entry.reason).toBe('url_specs-unsupported');
    expect(entry.unsupported).toContain('url_specs');
  });

  it('extractHttpHeaders ignores the container key it consumes elsewhere', () => {
    const result = extractHttpHeaders({ container: 'tar.gz', user_agent: ':fake' });
    expect(result.headers).toEqual({ 'user-agent': USER_AGENT_FAKE });
    expect(result.unsupportedKeys).toEqual([]);
  });
});

describe('tar containers (t40)', () => {
  it('infers tar from the cask container field for extension-less URLs (apache-directory-studio)', () => {
    const entry = convertToken('apache-directory-studio');
    expect(entry.status).toBe('ok');
    expect(entry.format).toBe('tar');
    expect(entry.manifest?.artifacts[0].format).toBe('tar');
  });

  it('infers tar from a .tar.gz URL suffix without a container field', () => {
    const entry = convertToken('tarball-sample');
    expect(entry.status).toBe('ok');
    expect(entry.manifest?.artifacts[0].format).toBe('tar');
  });

  it('stays failed with a clear reason when nothing hints the container', () => {
    const entry = convertToken('no-format-clue');
    expect(entry.status).toBe('failed');
    expect(entry.reason).toContain('unknown-format');
    expect(entry.reason).toContain('--format-hints or a container field');
  });

  it('rejects a container value the P0 client cannot unpack', () => {
    const entry = convertToken('container-invalid');
    expect(entry.status).toBe('failed');
    expect(entry.reason).toContain('unknown-format');
  });

  it('normalizeContainer collapses compressed tar variants to tar', () => {
    expect(normalizeContainer('tar.gz')).toBe('tar');
    expect(normalizeContainer('tgz')).toBe('tar');
    expect(normalizeContainer('tar.bz2')).toBe('tar');
    expect(normalizeContainer('gzip')).toBe('tar');
    expect(normalizeContainer('zip')).toBe('zip');
    expect(normalizeContainer('dmg')).toBe('dmg');
    expect(normalizeContainer('app')).toBeNull();
    expect(normalizeContainer('nonsense')).toBeNull();
    expect(normalizeContainer(undefined)).toBeNull();
  });

  it('inferDownloadFormat keeps the suffix-based tar detection', () => {
    expect(inferDownloadFormat('https://example.com/a.tar.gz')).toBe('tar');
    expect(inferDownloadFormat('https://example.com/a.tgz')).toBe('tar');
    expect(inferDownloadFormat('https://example.com/a.tar')).toBe('tar');
  });
});
