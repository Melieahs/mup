/**
 * Static Cask DSL reader (src/converter/ruby.ts).
 *
 * The reader turns any file under Casks into the same shape as the
 * formulae.brew.sh JSON API without executing Ruby, and it must report every
 * construct it cannot read statically instead of ignoring it.
 */

import { describe, expect, it } from 'vitest';
import { parseCaskRuby } from '../../src/converter/ruby.js';

const DESKFLOW = `
cask "deskflow" do
  arch arm: "arm64", intel: "x86_64"

  version "1.27.0"
  sha256 arm:   "1111111111111111111111111111111111111111111111111111111111111111",
         intel: "8aca3c77a1b16b9a3d6b8a380e5e38a0e6abf6d241bb32dcf3cf8b67abbff5d8"

  url "https://github.com/deskflow/deskflow/releases/download/v#{version}/deskflow-#{version}-macos-#{arch}.dmg"
  name "Deskflow"
  desc "Mouse and keyboard sharing utility"
  homepage "https://deskflow.org/"

  conflicts_with cask: "deskflow-dev"
  depends_on macos: :monterey

  app "Deskflow.app"

  zap trash: [
    "~/Library/Application Support/Deskflow",
    "~/Library/Preferences/org.deskflow.deskflow.plist",
  ]
end
`;

describe('parseCaskRuby', () => {
  it('reads token, version, arch-specific sha256 and interpolated url for x86_64', () => {
    const result = parseCaskRuby(DESKFLOW, { arch: 'x86_64' });
    expect(result.ok).toBe(true);
    expect(result.token).toBe('deskflow');
    expect(result.cask?.version).toBe('1.27.0');
    expect(result.cask?.url).toBe(
      'https://github.com/deskflow/deskflow/releases/download/v1.27.0/deskflow-1.27.0-macos-x86_64.dmg',
    );
    expect(result.cask?.sha256).toBe(
      '8aca3c77a1b16b9a3d6b8a380e5e38a0e6abf6d241bb32dcf3cf8b67abbff5d8',
    );
    expect(result.cask?.name).toEqual(['Deskflow']);
    expect(result.cask?.artifacts).toContainEqual({ app: ['Deskflow.app'] });
  });

  it('selects the arm64 url and sha256 for arm64', () => {
    const result = parseCaskRuby(DESKFLOW, { arch: 'arm64' });
    expect(result.ok).toBe(true);
    expect(result.cask?.url).toContain('macos-arm64.dmg');
    expect(result.cask?.sha256).toBe('1'.repeat(64));
  });

  it('keeps the dependency and zap trash arrays', () => {
    const result = parseCaskRuby(DESKFLOW, { arch: 'x86_64' });
    expect(result.cask?.depends_on).toEqual([{ macos: '12' }]);
    expect(result.cask?.artifacts).toContainEqual({
      zap: [
        {
          trash: [
            '~/Library/Application Support/Deskflow',
            '~/Library/Preferences/org.deskflow.deskflow.plist',
          ],
        },
      ],
    });
  });

  it('records unreadable constructs as unsupported instead of dropping them', () => {
    const result = parseCaskRuby(DESKFLOW, { arch: 'x86_64' });
    expect(result.unsupported.map((entry) => entry.feature)).toContain('conflicts_with');
  });

  it('activates only the matching on_arm / on_intel block', () => {
    const source = `
cask "pick" do
  version "2.0"

  on_arm do
    sha256 "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    url "https://example.com/pick-#{version}-arm64.zip"
  end

  on_intel do
    sha256 "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    url "https://example.com/pick-#{version}-x86_64.zip"
  end

  app "Pick.app"
end
`;
    const intel = parseCaskRuby(source, { arch: 'x86_64' });
    expect(intel.ok).toBe(true);
    expect(intel.cask?.url).toContain('x86_64');
    const arm = parseCaskRuby(source, { arch: 'arm64' });
    expect(arm.cask?.url).toContain('arm64');
  });

  it('reports a cask with no url as not convertible', () => {
    const result = parseCaskRuby('cask "broken" do\n  version "1.0"\nend\n', { arch: 'x86_64' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('url');
  });
});
