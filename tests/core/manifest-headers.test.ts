/**
 * t40: artifact.headers validation. The schema restricts keys to
 * user-agent/referer with string values; existing manifests must keep
 * validating unchanged. Also spot-checks real manifest fixtures.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { checkManifest } from '../../src/core/manifest.js';
import { convertCasks } from '../../src/converter/index.js';
import { USER_AGENT_BROWSER } from '../../src/converter/constants.js';
import type { Manifest } from '../../src/types.js';

const HOME = '/tmp/mup-headers-home';

function manifestWith(headers: unknown): Manifest {
  return {
    schemaVersion: 1,
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    artifacts: [
      {
        type: 'app',
        format: 'zip',
        url: 'https://example.com/demo-1.0.0.zip',
        sha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f9aa1b2c3d4e5f60718293a4b5c6d7e8f9a',
        bundleName: 'Demo.app',
        ...(headers !== undefined ? { headers: headers as Record<string, string> } : {}),
        install: { scope: 'user', dir: '~/Applications' },
      },
    ],
  } as unknown as Manifest;
}

function ruleIssues(m: Manifest): string[] {
  return checkManifest(m, { manifestPath: 'manifests/demo.json', home: HOME }).map((i) => i.rule + ': ' + i.detail);
}

describe('artifact.headers validation (t40)', () => {
  it('accepts a manifest with user-agent/referer headers', () => {
    const m = manifestWith({ 'user-agent': USER_AGENT_BROWSER, referer: 'https://example.com' });
    expect(ruleIssues(m)).toEqual([]);
  });

  it('rejects an unsupported header key', () => {
    const m = manifestWith({ cookie: 'steal' } as Record<string, string>);
    const issues = ruleIssues(m);
    expect(issues.join(' ')).toMatch(/cookie|additional|schema|V2/);
  });

  it('rejects a non-string header value', () => {
    const m = manifestWith({ 'user-agent': 42 } as unknown as Record<string, string>);
    expect(ruleIssues(m).join(' ')).toMatch(/user-agent|type|schema|V2/);
  });

  it('collects 20+ real manifests (official source snapshot + converted cask shapes) and keeps them valid', () => {
    // 20 manifests snapshotted from the official source repo (real, currently
    // published manifests) must keep validating after the schema change.
    const snapshotDir = path.resolve('tests/fixtures/real-source-snapshot');
    const snapshots = readdirSync(snapshotDir).filter((entry) => entry.endsWith('.json'));
    expect(snapshots.length).toBeGreaterThanOrEqual(20);
    const candidates: { label: string; parsed: unknown }[] = snapshots.map((entry) => ({
      label: 'snapshot/' + entry,
      parsed: JSON.parse(readFileSync(path.join(snapshotDir, entry), 'utf8')),
    }));
    // Plus the valid hand fixtures and every ok manifest converted from the
    // real-shape cask fixtures (what the next official source build emits).
    for (const valid of ['tests/fixtures/repo/manifests/hello-zip.json', 'tests/fixtures/repo/manifests/fixture-hello.json']) {
      candidates.push({ label: valid, parsed: JSON.parse(readFileSync(path.resolve(valid), 'utf8')) });
    }
    const caskDir = path.resolve('tests/fixtures/casks');
    const casks = readdirSync(caskDir)
      .filter((entry) => entry.endsWith('.json'))
      .map((entry) => JSON.parse(readFileSync(path.join(caskDir, entry), 'utf8')));
    const converted = convertCasks(casks, { arch: 'x86_64', macos: 26, now: '2026-12-07T09:00:00Z', home: HOME });
    for (const entry of converted.packages) {
      if (entry.status === 'ok' && entry.manifest !== undefined) {
        candidates.push({ label: 'converted/' + entry.id, parsed: entry.manifest });
      }
    }
    for (const { label, parsed } of candidates) {
      const issues = checkManifest(parsed, { manifestPath: label, home: HOME });
      expect(issues, label).toEqual([]);
    }
  });
});
