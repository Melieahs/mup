import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateAgainstSchema } from '../../src/core/schema/validator.js';
import { manifestSchema } from '../../src/core/schema/manifest-schema.generated.js';

const schemaOnDisk = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../schema/manifest.schema.json', import.meta.url)), 'utf8'),
);

describe('generated schema', () => {
  it('is in sync with schema/manifest.schema.json', () => {
    expect(manifestSchema).toEqual(schemaOnDisk);
  });
});

describe('validateAgainstSchema', () => {
  it('accepts a conforming manifest', () => {
    const manifest = {
      schemaVersion: 1,
      id: 'demo',
      name: 'Demo',
      version: '1.0.0',
      artifacts: [
        {
          type: 'app',
          format: 'zip',
          url: 'https://example.com/demo.zip',
          bundleName: 'Demo.app',
          install: { scope: 'user', dir: '~/Applications' },
        },
      ],
    };
    expect(validateAgainstSchema(manifest, manifestSchema)).toEqual([]);
  });

  it('reports missing required properties', () => {
    const issues = validateAgainstSchema({ schemaVersion: 1, id: 'demo' }, manifestSchema);
    const messages = issues.map((issue) => issue.message);
    expect(messages).toContain('must have required property "name"');
    expect(messages).toContain('must have required property "version"');
    expect(messages).toContain('must have required property "artifacts"');
  });

  it('reports the instance path of nested failures', () => {
    const issues = validateAgainstSchema(
      {
        schemaVersion: 1,
        id: 'demo',
        name: 'Demo',
        version: '1.0.0',
        artifacts: [
          {
            type: 'app',
            format: 'zip',
            url: 'https://example.com/demo.zip',
            bundleName: 'Demo.app',
            install: { scope: 'user', dir: '/Applications' },
            unexpected: true,
          },
        ],
      },
      manifestSchema,
    );
    expect(issues.some((issue) => issue.path === '$.artifacts[0].unexpected')).toBe(true);
  });

  it('rejects a malformed sha256', () => {
    const issues = validateAgainstSchema(
      {
        schemaVersion: 1,
        id: 'demo',
        name: 'Demo',
        version: '1.0.0',
        artifacts: [
          {
            type: 'app',
            format: 'zip',
            url: 'https://example.com/demo.zip',
            sha256: 'XYZ',
            bundleName: 'Demo.app',
            install: { scope: 'user', dir: '~/Applications' },
          },
        ],
      },
      manifestSchema,
    );
    expect(issues.some((issue) => issue.path === '$.artifacts[0].sha256')).toBe(true);
  });

  it('fails closed on unsupported keywords', () => {
    const issues = validateAgainstSchema({}, { type: 'object', minProperties: 1 });
    expect(issues.map((issue) => issue.message)).toContain('unsupported schema keyword "minProperties"');
  });

  it('validates uri format', () => {
    const issues = validateAgainstSchema({ url: 'not a url' }, { type: 'object', properties: { url: { type: 'string', format: 'uri' } } });
    expect(issues.some((issue) => issue.message.includes('absolute URI'))).toBe(true);
  });
});
