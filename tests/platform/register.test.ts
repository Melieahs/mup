import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerApplication } from '../../src/platform/register.js';

const made: string[] = [];

function makeApp(name: string, plist: string): string {
  const root = mkdtempSync(path.join(tmpdir(), 'mup-reg-'));
  made.push(root);
  const app = path.join(root, name + '.app');
  mkdirSync(path.join(app, 'Contents'), { recursive: true });
  writeFileSync(path.join(app, 'Contents', 'Info.plist'), plist);
  return app;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function plist(body: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>CFBundleIdentifier</key><string>com.example.test</string>',
    body,
    '</dict></plist>',
  ].join('\n');
}

describe('registerApplication', () => {
  it('flags menu-bar apps that declare LSUIElement', () => {
    const app = makeApp('MenuBar', plist('<key>LSUIElement</key><true/>'));
    const result = registerApplication(app);
    expect(result.menuBarOnly).toBe(true);
    expect(typeof result.registered).toBe('boolean');
  });

  it('flags background-only apps', () => {
    const app = makeApp('Background', plist('<key>LSBackgroundOnly</key><true/>'));
    expect(registerApplication(app).menuBarOnly).toBe(true);
  });

  it('treats a regular GUI app as visible', () => {
    const app = makeApp('Normal', plist(''));
    const result = registerApplication(app);
    expect(result.menuBarOnly).toBe(false);
    expect(typeof result.registered).toBe('boolean');
  });
});
