/**
 * Minimal, fail-closed JSON Schema validator (architecture A2 / section 7).
 *
 * Only the keyword subset used by schema/manifest.schema.json is implemented.
 * Any other keyword in a schema is itself reported as an error instead of being
 * ignored, so a future schema change can never silently weaken validation
 * (no third-party runtime dependency, per the project constraints).
 */

export interface SchemaIssue {
  /** Instance path: "$", "$.id", "$.artifacts[0].install.dir". */
  path: string;
  message: string;
}

type JsonSchema = unknown;

const ANNOTATIONS = new Set([
  '$schema',
  '$id',
  '$comment',
  'title',
  'description',
  'default',
  'examples',
]);

const APPLICATORS = new Set([
  '$ref',
  '$defs',
  'type',
  'const',
  'enum',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'minItems',
  'minLength',
  'minimum',
  'maximum',
  'pattern',
  'format',
  'allOf',
  'if',
  'then',
  'else',
]);

const FORMATS = new Set(['uri', 'date-time']);

function pathKey(base: string, key: string): string {
  return base + '.' + key;
}

function pathIndex(base: string, index: number): string {
  return base + '[' + index + ']';
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isInteger(value)) return 'integer';
  return typeof value;
}

function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function resolvePointer(root: unknown, ref: string): unknown {
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) return undefined;
  let node: unknown = root;
  for (const rawSegment of ref.slice(2).split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object' || !(segment in (node as Record<string, unknown>))) {
      return undefined;
    }
    node = (node as Record<string, unknown>)[segment];
  }
  return node;
}

function isValidUri(value: string): boolean {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value);
  if (!match) return false;
  if (match[1].toLowerCase() === 'file') {
    // file URLs must at least carry a path.
    return value.length > 'file://'.length;
  }
  return true;
}

function isValidDateTime(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value);
}

function lookupFormat(format: string, value: string): string | null {
  if (!FORMATS.has(format)) {
    return 'unsupported schema format "' + format + '"';
  }
  if (format === 'uri' && !isValidUri(value)) {
    return 'must be an absolute URI with a scheme';
  }
  if (format === 'date-time' && !isValidDateTime(value) && Number.isNaN(Date.parse(value))) {
    return 'must be an RFC 3339 date-time';
  }
  return null;
}

function validateNode(
  instance: unknown,
  schema: JsonSchema,
  instancePath: string,
  root: unknown,
  issues: SchemaIssue[],
  depth: number,
): void {
  if (schema === true) return;
  if (schema === false) {
    issues.push({ path: instancePath, message: 'is not allowed' });
    return;
  }
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    issues.push({ path: instancePath, message: 'schema node must be an object or boolean' });
    return;
  }
  if (depth > 64) {
    issues.push({ path: instancePath, message: 'schema $ref nesting is too deep' });
    return;
  }
  const s = schema as Record<string, unknown>;

  for (const keyword of Object.keys(s)) {
    if (!ANNOTATIONS.has(keyword) && !APPLICATORS.has(keyword)) {
      issues.push({ path: instancePath, message: 'unsupported schema keyword "' + keyword + '"' });
    }
  }

  if (typeof s.$ref === 'string') {
    const target = resolvePointer(root, s.$ref);
    if (target === undefined) {
      issues.push({ path: instancePath, message: 'unresolvable $ref "' + s.$ref + '"' });
    } else {
      validateNode(instance, target, instancePath, root, issues, depth + 1);
    }
  }

  if (typeof s.type === 'string') {
    if (!matchesType(instance, s.type)) {
      issues.push({ path: instancePath, message: 'must be of type ' + s.type });
      return;
    }
  } else if (Array.isArray(s.type)) {
    const expected = s.type.filter((entry): entry is string => typeof entry === 'string');
    if (!expected.some((entry) => matchesType(instance, entry))) {
      issues.push({ path: instancePath, message: 'must be of type ' + expected.join(' or ') });
      return;
    }
  }

  if ('const' in s && !sameJson(instance, s.const)) {
    issues.push({ path: instancePath, message: 'must be equal to ' + JSON.stringify(s.const) });
  }

  if (Array.isArray(s.enum)) {
    if (!s.enum.some((candidate) => sameJson(instance, candidate))) {
      issues.push({
        path: instancePath,
        message: 'must be one of ' + s.enum.map((v) => JSON.stringify(v)).join(', '),
      });
    }
  }

  if (typeof instance === 'string') {
    if (typeof s.minLength === 'number' && instance.length < s.minLength) {
      issues.push({ path: instancePath, message: 'must be at least ' + s.minLength + ' characters long' });
    }
    if (typeof s.pattern === 'string') {
      let regex: RegExp | null = null;
      try {
        regex = new RegExp(s.pattern);
      } catch {
        issues.push({ path: instancePath, message: 'unsupported schema pattern "' + s.pattern + '"' });
      }
      if (regex && !regex.test(instance)) {
        issues.push({ path: instancePath, message: 'must match pattern "' + s.pattern + '"' });
      }
    }
    if (typeof s.format === 'string') {
      const problem = lookupFormat(s.format, instance);
      if (problem) issues.push({ path: instancePath, message: problem });
    }
  }

  if (typeof instance === 'number') {
    if (typeof s.minimum === 'number' && instance < s.minimum) {
      issues.push({ path: instancePath, message: 'must be >= ' + s.minimum });
    }
    if (typeof s.maximum === 'number' && instance > s.maximum) {
      issues.push({ path: instancePath, message: 'must be <= ' + s.maximum });
    }
  }

  if (Array.isArray(instance)) {
    if (typeof s.minItems === 'number' && instance.length < s.minItems) {
      issues.push({ path: instancePath, message: 'must contain at least ' + s.minItems + ' item(s)' });
    }
    if (s.items !== undefined) {
      instance.forEach((item, index) => {
        validateNode(item, s.items, pathIndex(instancePath, index), root, issues, depth + 1);
      });
    }
  }

  if (instance !== null && typeof instance === 'object' && !Array.isArray(instance)) {
    const obj = instance as Record<string, unknown>;
    if (Array.isArray(s.required)) {
      for (const key of s.required) {
        if (typeof key === 'string' && !(key in obj)) {
          issues.push({ path: instancePath, message: 'must have required property "' + key + '"' });
        }
      }
    }
    const properties =
      s.properties !== null && typeof s.properties === 'object' && !Array.isArray(s.properties)
        ? (s.properties as Record<string, unknown>)
        : {};
    for (const [key, childSchema] of Object.entries(properties)) {
      if (key in obj) {
        validateNode(obj[key], childSchema, pathKey(instancePath, key), root, issues, depth + 1);
      }
    }
    if (s.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in properties)) {
          issues.push({ path: pathKey(instancePath, key), message: 'additional property is not allowed' });
        }
      }
    } else if (s.additionalProperties !== undefined && s.additionalProperties !== true) {
      for (const key of Object.keys(obj)) {
        if (!(key in properties)) {
          validateNode(obj[key], s.additionalProperties, pathKey(instancePath, key), root, issues, depth + 1);
        }
      }
    }
  }

  if (Array.isArray(s.allOf)) {
    s.allOf.forEach((subschema) => {
      validateNode(instance, subschema, instancePath, root, issues, depth + 1);
    });
  }

  if (s.if !== undefined) {
    const conditionIssues: SchemaIssue[] = [];
    validateNode(instance, s.if, instancePath, root, conditionIssues, depth + 1);
    if (conditionIssues.length === 0 && s.then !== undefined) {
      validateNode(instance, s.then, instancePath, root, issues, depth + 1);
    } else if (conditionIssues.length > 0 && s.else !== undefined) {
      validateNode(instance, s.else, instancePath, root, issues, depth + 1);
    }
  }
}

/** Validate an instance against a schema; returns every issue found. */
export function validateAgainstSchema(instance: unknown, schema: JsonSchema): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  validateNode(instance, schema, '$', schema, issues, 0);
  return issues;
}
