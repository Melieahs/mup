/**
 * Static checks for the single-file binary build (t33). The real build is
 * exercised by npm run build:sea; these assertions keep the wiring (entry
 * without top-level await, bundler dependencies, postject flags, CI runner)
 * from silently regressing during refactors.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (relative: string) => readFileSync(path.join(ROOT, relative), 'utf8');

describe('Node SEA build', () => {
  it('keeps the CLI version in sync with package.json', () => {
    const pkg = JSON.parse(read('package.json')) as { version: string };
    const match = /MUP_VERSION = '([^']+)'/.exec(read('src/cli/env.ts'));
    expect(match?.[1]).toBe(pkg.version);
  });

  it('keeps the entry free of top-level await (CommonJS cannot express it)', () => {
    const entry = read('src/index.ts');
    expect(entry).not.toMatch(/^\s*await\s/m);
    expect(entry).not.toContain('await main(');
    expect(entry).toContain('process.exitCode');
  });

  it('exposes build:sea with the bundler and injection dependencies', () => {
    const pkg = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts['build:sea']).toBe('node scripts/build-sea.mjs');
    expect(pkg.devDependencies.esbuild).toBeTruthy();
    expect(pkg.devDependencies.postject).toBeTruthy();
    // The default build must keep the Node shim used by docs and npm test.
    expect(pkg.scripts.build).toContain('make-cli-shim');
  });

  it('uses the mandatory Mach-O segment, sentinel fuse and ad-hoc signature', () => {
    const script = read('scripts/build-sea.mjs');
    expect(script).toContain('--experimental-sea-config');
    expect(script).toContain('NODE_SEA_BLOB');
    expect(script).toContain('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2');
    expect(script).toContain('--macho-segment-name');
    expect(script).toContain("'NODE_SEA'");
    expect(script).toContain("'--sign', '-'");
    expect(script).toContain("'-darwin-'");
    expect(script).toContain('sea-tmp');
  });

  it('ships the GitHub Actions workflow for the x64 runner', () => {
    const workflow = read('.github/workflows/build-binary.yml');
    expect(workflow).toContain('macos-15-intel');
    expect(workflow).toContain("node-version: '24'");
    expect(workflow).toContain('npm ci');
    expect(workflow).toContain('npm run build:sea');
    expect(workflow).toContain('actions/upload-artifact');
    expect(workflow).toContain('workflow_dispatch');
    expect(workflow).not.toContain('gh release create');
  });
});
