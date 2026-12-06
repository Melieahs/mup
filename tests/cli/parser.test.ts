import { describe, expect, it } from 'vitest';
import { parseArgv } from '../../src/cli/parser.js';
import { REGISTRY } from '../../src/cli/registry.js';

function parse(argv: string[]) {
  return parseArgv(argv, REGISTRY);
}

describe('argv parser', () => {
  it('resolves a command with positionals and global flags before it', () => {
    const args = parse(['--json', 'install', 'hello', 'world', '-y']);
    expect(args.command).toBe('install');
    expect(args.positionals).toEqual(['hello', 'world']);
    expect(args.global.json).toBe(true);
    expect(args.global.yes).toBe(true);
  });

  it('accepts long options with separate and inline values', () => {
    const args = parse(['repo', 'add', 'local', '--path', '/tmp/repo', '--priority=200']);
    expect(args.positionals).toEqual(['add', 'local']);
    expect(args.options.path).toBe('/tmp/repo');
    expect(args.options.priority).toBe('200');
  });

  it('treats everything after -- as positionals', () => {
    const args = parse(['remove', '--', '--json']);
    expect(args.positionals).toEqual(['--json']);
    expect(args.global.json).toBe(false);
  });

  it('rejects unknown commands', () => {
    expect(() => parse(['bogus'])).toThrowError(/未知命令/);
  });

  it('rejects unknown flags', () => {
    expect(() => parse(['list', '--bogus'])).toThrowError(/未知选项/);
  });

  it('rejects a missing option value', () => {
    expect(() => parse(['repo', 'add', 'local', '--path'])).toThrowError(/需要值|缺少/);
  });

  it('enforces positional counts', () => {
    expect(() => parse(['install'])).toThrowError(/至少 1 个包名/);
    expect(() => parse(['show'])).toThrowError(/1 个包名/);
    expect(() => parse(['show', 'a', 'b'])).toThrowError(/最多接受/);
    expect(() => parse([])).not.toThrow();
  });
});
