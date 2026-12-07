import { describe, expect, it } from 'vitest';
import {
  cleanDescription, escapeRegExp, inferBundleName, normalizeMinOs, stripTag,
  titleCaseRepo, vendorFromBundleId,
} from '../../src/generator/naming.js';

describe('naming helpers', () => {
  it('title-cases repository names', () => {
    expect(titleCaseRepo('visual-studio-code')).toBe('Visual Studio Code');
    expect(titleCaseRepo('iTerm2')).toBe('iTerm2');
    expect(titleCaseRepo('my-app_2')).toBe('My App 2');
  });

  it('strips one leading v from tags', () => {
    expect(stripTag('v1.2.3')).toBe('1.2.3');
    expect(stripTag('V1.2.3')).toBe('1.2.3');
    expect(stripTag('vv1')).toBe('v1');
  });

  it('normalizes LSMinimumSystemVersion to the manifest os.min form', () => {
    expect(normalizeMinOs('13.0')).toBe('13');
    expect(normalizeMinOs('11.2.3')).toBe('11');
    expect(normalizeMinOs('10.15.7')).toBe('10.15');
    expect(normalizeMinOs('10.15')).toBe('10.15');
    expect(normalizeMinOs('10.15.7.1')).toBeUndefined();
    expect(normalizeMinOs('not-a-version')).toBeUndefined();
    expect(normalizeMinOs(undefined)).toBeUndefined();
  });

  it('infers bundle names only from explicit .app asset names', () => {
    expect(inferBundleName('Demo.app.zip')).toBe('Demo.app');
    expect(inferBundleName('Demo.app.tar.gz')).toBe('Demo.app');
    expect(inferBundleName('Demo.app.tgz')).toBe('Demo.app');
    expect(inferBundleName('Demo-1.2.3.zip')).toBeUndefined();
    expect(inferBundleName('Demo.zip')).toBeUndefined();
  });

  it('cleans release notes and escapes regular expressions', () => {
    const description = cleanDescription('# Title\n\n![shot](https://x/y.png) **bold** [link](https://x)');
    expect(description).toBe('Title shot bold link');
    expect(cleanDescription('   ')).toBeUndefined();
    expect(escapeRegExp('a+b.c$')).toBe('a\\+b\\.c\\$');
  });

  it('derives the vendor from the first bundle id segment', () => {
    expect(vendorFromBundleId('com.example.demo')).toBe('com');
    expect(vendorFromBundleId(undefined)).toBeUndefined();
  });
});
