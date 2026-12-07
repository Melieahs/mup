/**
 * Static Homebrew Cask DSL reader.
 *
 * Feed this module a `Casks/*.rb` file and it returns the same shape as the
 * formulae.brew.sh JSON API, so the existing mapCask converter can turn it into
 * a mup manifest. Nothing is executed: the supported Ruby subset is read
 * line-oriented and any construct that cannot be read statically is reported as
 * an unsupported feature instead of being silently ignored.
 *
 * Supported constructs (the common cask surface):
 *   cask "token" do ... end
 *   arch arm: "arm64", intel: "x86_64"
 *   version "...", sha256 "..." / sha256 :no_check / sha256 arm: "...", intel: "..."
 *   url "..." (interpolates #{version} and #{arch})
 *   name "...", desc "...", homepage "..."
 *   app "X.app"[, target: "Y.app"], pkg "...", binary "...", manpage "...",
 *   command_wrapper "...", *_completion, font, colorpicker, qlplugin, ...
 *   uninstall quit: ..., launchctl: ..., pkgutil: ..., delete: [...]
 *   zap trash: [...], zap rmdir: [...]
 *   depends_on macos: :monterey, depends_on arch: :x86_64
 *   auto_updates true
 *   on_arm do ... end / on_intel do ... end (the matching block wins)
 */

import { MACOS_CODE_NAMES } from './variants.js';
import type { CaskObject } from './types.js';

export interface RubyParseOptions {
  /** Target architecture: selects the arch / sha256 map entry. */
  arch: 'x86_64' | 'arm64';
  /** Fallback token when the file has no `cask "<token>" do` line. */
  tokenHint?: string;
}

export interface RubyUnsupported {
  feature: string;
  reason: string;
}

export interface RubyParseResult {
  ok: boolean;
  error?: string;
  token?: string;
  cask?: CaskObject;
  unsupported: RubyUnsupported[];
}

const ARCH_DEFAULTS: Record<'x86_64' | 'arm64', { arm: string; intel: string }> = {
  x86_64: { arm: 'arm64', intel: 'x86_64' },
  arm64: { arm: 'arm64', intel: 'x86_64' },
};

const ARTIFACT_KEYS = new Set([
  'app',
  'pkg',
  'binary',
  'manpage',
  'command_wrapper',
  'bash_completion',
  'zsh_completion',
  'fish_completion',
  'generate_completions_from_executable',
  'font',
  'colorpicker',
  'qlplugin',
  'mdimporter',
  'prefpane',
  'screen_saver',
  'input_method',
  'keyboard_layout',
  'service',
  'audio_unit_plugin',
  'vst_plugin',
  'vst3_plugin',
  'dictionary',
  'suite',
  'installer',
  'app_image',
  'preflight_steps',
  'postflight_steps',
]);

/** Remove a trailing Ruby comment while leaving string literals untouched. */
function stripComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') return line.slice(0, i);
  }
  return line;
}

/** All quoted string literals in a fragment, unescaped. */
function allStrings(fragment: string): string[] {
  const values: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(fragment)) !== null) {
    const raw = match[1] ?? match[2] ?? '';
    values.push(raw.replace(/\\(["'\\])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t'));
  }
  return values;
}

/** The first quoted string of a fragment. */
function firstString(fragment: string): string | undefined {
  return allStrings(fragment)[0];
}

interface KvEntry {
  key: string;
  raw: string;
}

/** Split `key: value, key2: value2` into entries; bare values become key "". */
function splitKv(fragment: string): KvEntry[] {
  const entries: KvEntry[] = [];
  const re = /(\w+):\s*/g;
  const positions: { key: string; start: number; valueStart: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(fragment)) !== null) {
    positions.push({ key: match[1], start: match.index, valueStart: re.lastIndex });
  }
  if (positions.length === 0) {
    const trimmed = fragment.trim();
    if (trimmed !== '') entries.push({ key: '', raw: trimmed });
    return entries;
  }
  for (let i = 0; i < positions.length; i += 1) {
    const end = i + 1 < positions.length ? positions[i + 1].start : fragment.length;
    entries.push({ key: positions[i].key, raw: fragment.slice(positions[i].valueStart, end).trim() });
  }
  return entries;
}

function symbolValue(raw: string): string | undefined {
  const match = /^:([A-Za-z0-9_]+)$/.exec(raw.trim());
  return match ? match[1] : undefined;
}

/** Turn a Ruby scalar into a JS value (string / boolean / number / symbol / array). */
function scalarValue(raw: string): unknown {
  const trimmed = raw.trim().replace(/,$/, '').trim();
  if (trimmed === '') return undefined;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'nil') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const symbol = symbolValue(trimmed);
  if (symbol !== undefined) return ':' + symbol;
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    const strings = allStrings(inner);
    if (strings.length > 0) return strings;
    return splitKv(inner)
      .flatMap((entry) => allStrings(entry.raw))
      .filter((value) => value !== '');
  }
  const strings = allStrings(trimmed);
  if (strings.length > 0) return strings[0];
  return undefined;
}

function parseMacosSymbol(value: string): string | undefined {
  const match = /^(>=|<=|==|>|<)?\s*:([A-Za-z0-9_]+)$/.exec(value.trim());
  if (match === null) return undefined;
  const major = MACOS_CODE_NAMES[match[2]];
  if (major === undefined) return undefined;
  return (match[1] ?? '') + String(major);
}

function parseMacosValue(raw: unknown): unknown {
  if (typeof raw === 'string') {
    const direct = parseMacosSymbol(raw);
    if (direct !== undefined) return direct;
    return raw;
  }
  if (Array.isArray(raw)) {
    const values = raw.map((entry) => parseMacosValue(entry));
    return values.length > 0 ? values : raw;
  }
  return raw;
}

function interpolate(text: string, vars: Record<string, string>): { value: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const value = text.replace(/#\{([^}]+)\}/g, (whole, expr: string) => {
    const trimmed = expr.trim();
    const replacement = vars[trimmed];
    if (replacement === undefined) {
      unresolved.push(trimmed);
      return whole;
    }
    return replacement;
  });
  return { value, unresolved };
}

function parseArchMap(raw: string): { arm?: string; intel?: string } {
  const result: { arm?: string; intel?: string } = {};
  for (const entry of splitKv(raw)) {
    const value = firstString(entry.raw);
    if (value === undefined) continue;
    if (entry.key === 'arm') result.arm = value;
    if (entry.key === 'intel') result.intel = value;
  }
  return result;
}

function blockKeyword(line: string): string | undefined {
  const match = /^(\w+)(?:\s+.*)?\s+do(?:\s*\|[^|]*\|)?\s*$/.exec(line);
  return match ? match[1] : undefined;
}

function endsBlock(line: string): boolean {
  return line.trim() === 'end';
}

/** Keys that start a statement; every other "key: value" line is a continuation. */
const STATEMENT_KEYS = new Set<string>([
  'arch',
  'version',
  'sha256',
  'url',
  'name',
  'desc',
  'homepage',
  'auto_updates',
  'depends_on',
  'uninstall',
  'zap',
  'conflicts_with',
  'caveats',
  'livecheck',
  'preflight',
  'postflight',
  'uninstall_preflight',
  'uninstall_postflight',
  'on_arm',
  'on_intel',
  'cask',
  'end',
  ...ARTIFACT_KEYS,
]);

/**
 * Join continuation lines such as
 *   sha256 arm:   "…",
 *          intel: "…"
 * into one logical statement. A continuation is a trimmed "key: value" line
 * whose key is not a statement keyword, following a line that ends in a comma.
 */
function joinContinuations(rawLines: string[]): string[] {
  const lines: string[] = [];
  for (const raw of rawLines) {
    const line = raw.trim();
    if (line === '') continue;
    const match = /^([a-z][a-z0-9_]*)\s*:/.exec(line);
    const previous = lines.length > 0 ? lines[lines.length - 1] : undefined;
    const isContinuation =
      match !== null &&
      !STATEMENT_KEYS.has(match[1]) &&
      previous !== undefined &&
      previous.endsWith(',');
    if (isContinuation) lines[lines.length - 1] = previous + ' ' + line;
    else lines.push(line);
  }
  return lines;
}

export function parseCaskRuby(source: string, options: RubyParseOptions): RubyParseResult {
  const unsupported: RubyUnsupported[] = [];
  const lines = joinContinuations(
    source
      .split(/\r?\n/)
      .map((line) => stripComment(line))
      .filter((line) => line.trim() !== ''),
  );

  const headings = lines.filter((line) => /^cask\s+["']/.test(line));
  if (headings.length === 0) {
    return {
      ok: false,
      error: 'no cask block found' + (options.tokenHint === undefined ? '' : ' (hint: ' + options.tokenHint + ')'),
      unsupported,
    };
  }
  const token = firstString(headings[0].replace(/^cask\s+/, ''));
  if (token === undefined) return { ok: false, error: 'cask block has no token', unsupported };

  const archMap = { ...ARCH_DEFAULTS[options.arch] };
  const vars: Record<string, string> = {
    version: '',
    arch: options.arch === 'arm64' ? archMap.arm : archMap.intel,
  };

  let version: string | undefined;
  let sha256: unknown;
  let url: string | undefined;
  const names: string[] = [];
  let desc: string | undefined;
  let homepage: string | undefined;
  let autoUpdates: boolean | undefined;
  const artifacts: Record<string, unknown>[] = [];
  const dependsOn: Record<string, unknown>[] = [];

  let depth = 0;
  const activeStack: boolean[] = [];
  let skipUntilDepth = -1;

  const isActive = (): boolean => activeStack.every((entry) => entry);

  for (let li = 0; li < lines.length; li += 1) {
    let line = lines[li];

    // A cask header only opens the outer block; it is not a statement.
    if (/^cask\s+["']/.test(line)) {
      if (depth === 0) {
        depth = 1;
        activeStack.push(true);
      }
      continue;
    }

    // Multi-line array: `zap trash: [` ... `]`.
    if (line.includes('[') && !line.includes(']')) {
      const collected: string[] = [line];
      while (li + 1 < lines.length) {
        li += 1;
        collected.push(lines[li]);
        if (lines[li].includes(']')) break;
      }
      line = collected.join(' ');
    }

    if (depth === 0) continue;

    if (skipUntilDepth >= 0) {
      // Keep depth and the active stack balanced while skipping a block that
      // does not apply to this architecture (nested blocks included).
      if (blockKeyword(line) !== undefined) {
        depth += 1;
        activeStack.push(false);
      } else if (endsBlock(line)) {
        depth -= 1;
        activeStack.pop();
        if (depth < skipUntilDepth) skipUntilDepth = -1;
      }
      continue;
    }

    const keyword = blockKeyword(line);
    if (keyword !== undefined) {
      depth += 1;
      const kindActive =
        keyword === 'on_arm' ? options.arch === 'arm64' : keyword === 'on_intel' ? options.arch === 'x86_64' : false;
      const active = (keyword === 'on_arm' || keyword === 'on_intel' ? kindActive : false) && isActive();
      activeStack.push(active);
      if (!active) skipUntilDepth = depth;
      continue;
    }
    if (endsBlock(line)) {
      depth -= 1;
      activeStack.pop();
      continue;
    }
    if (!isActive()) continue;

    const match = /^(\w+)\b/.exec(line);
    if (match === null) continue;
    const key = match[1];
    const rest = line.slice(key.length).trim();

    switch (key) {
      case 'arch': {
        const parsed = parseArchMap(rest);
        if (parsed.arm !== undefined) archMap.arm = parsed.arm;
        if (parsed.intel !== undefined) archMap.intel = parsed.intel;
        vars.arch = options.arch === 'arm64' ? archMap.arm : archMap.intel;
        break;
      }
      case 'version': {
        const value = firstString(rest) ?? symbolValue(rest);
        if (value === undefined) {
          unsupported.push({ feature: 'ruby:version', reason: '无法解析 version: ' + rest });
          break;
        }
        version = value;
        vars.version = value;
        break;
      }
      case 'sha256': {
        const entries = splitKv(rest);
        if (entries.length === 1 && entries[0].key === '') {
          const rawValue = entries[0].raw.trim();
          sha256 = /^:no_check$/.test(rawValue) ? 'no_check' : firstString(rawValue) ?? rawValue;
          break;
        }
        const byArch = parseArchMap(rest);
        sha256 = options.arch === 'arm64' ? byArch.arm : byArch.intel;
        if (sha256 === undefined) {
          unsupported.push({ feature: 'ruby:sha256', reason: '缺本机架构的 sha256: ' + rest });
        }
        break;
      }
      case 'url': {
        const raw = firstString(rest);
        if (raw === undefined) {
          unsupported.push({ feature: 'ruby:url', reason: 'url 不是字符串字面量（可能是 Ruby 块，P0 不支持）' });
          break;
        }
        const { value, unresolved } = interpolate(raw, vars);
        for (const expr of unresolved) {
          unsupported.push({ feature: 'ruby:interpolation', reason: 'url 含无法静态解析的插值 #{' + expr + '}' });
        }
        url = value;
        break;
      }
      case 'name': {
        const value = firstString(rest);
        if (value !== undefined) names.push(value);
        break;
      }
      case 'desc': {
        const value = firstString(rest);
        if (value !== undefined) desc = value;
        break;
      }
      case 'homepage': {
        const value = firstString(rest);
        if (value !== undefined) homepage = value;
        break;
      }
      case 'auto_updates': {
        autoUpdates = rest.trim() === 'true';
        break;
      }
      case 'depends_on': {
        const entry: Record<string, unknown> = {};
        for (const kv of splitKv(rest)) {
          const value = scalarValue(kv.raw);
          if (kv.key === 'macos') entry.macos = parseMacosValue(value);
          else if (kv.key === 'maximum_macos') entry.maximum_macos = parseMacosValue(value);
          else if (kv.key === 'arch') entry.arch = value;
          else if (kv.key === 'cask') {
            unsupported.push({ feature: 'depends:cask', reason: 'mup 不处理 cask 依赖: ' + String(value) });
          } else if (kv.key === 'formula') {
            unsupported.push({ feature: 'depends:formula', reason: 'mup 不处理 formula 依赖: ' + String(value) });
          } else if (kv.key !== '') entry[kv.key] = value;
        }
        if (Object.keys(entry).length > 0) dependsOn.push(entry);
        break;
      }
      case 'uninstall': {
        const entry: Record<string, unknown> = {};
        for (const kv of splitKv(rest)) entry[kv.key] = scalarValue(kv.raw);
        artifacts.push({ uninstall: [entry] });
        break;
      }
      case 'zap': {
        const entry: Record<string, unknown> = {};
        for (const kv of splitKv(rest)) entry[kv.key] = scalarValue(kv.raw);
        artifacts.push({ zap: [entry] });
        break;
      }
      case 'conflicts_with': {
        unsupported.push({ feature: 'conflicts_with', reason: 'declares a conflict with ' + rest + ' (upstream; not enforced by mup)' });
        break;
      }
      case 'caveats': {
        unsupported.push({ feature: 'caveats', reason: 'Cask caveats 未迁移' });
        break;
      }
      case 'livecheck':
        unsupported.push({ feature: 'livecheck', reason: 'livecheck 是更新探测，mup 不用' });
        break;
      case 'preflight':
      case 'postflight':
      case 'uninstall_preflight':
      case 'uninstall_postflight':
        unsupported.push({ feature: 'ruby:' + key, reason: key + ' 是 Ruby 钩子，P0 不执行' });
        break;
      default: {
        if (ARTIFACT_KEYS.has(key)) {
          if (key === 'app') {
            const appPath = firstString(rest);
            if (appPath === undefined) break;
            const targetMatch = /target:\s*["']([^"']+)["']/.exec(rest);
            const entry: Record<string, unknown> = { app: [appPath] };
            if (targetMatch !== null) entry.target = targetMatch[1];
            artifacts.push(entry);
            break;
          }
          const value = firstString(rest);
          artifacts.push({ [key]: value === undefined ? [] : [value] });
          break;
        }
        unsupported.push({ feature: 'ruby:' + key, reason: '未识别的 Cask DSL 语句: ' + key });
      }
    }
  }

  if (url === undefined) return { ok: false, token, error: 'cask has no url', unsupported };
  if (version === undefined) return { ok: false, token, error: 'cask has no version', unsupported };

  // A url that appears before version still gets interpolated once version is known.
  const finalUrl = interpolate(url, vars);
  for (const expr of finalUrl.unresolved) {
    if (!unsupported.some((entry) => entry.feature === 'ruby:interpolation' && entry.reason.includes(expr))) {
      unsupported.push({ feature: 'ruby:interpolation', reason: 'url 含无法静态解析的插值 #{' + expr + '}' });
    }
  }

  const cask: CaskObject = {
    token,
    version,
    url: finalUrl.value,
    name: names,
    desc,
    homepage,
    artifacts,
    depends_on: dependsOn,
    auto_updates: autoUpdates,
  };
  if (sha256 !== undefined) cask.sha256 = sha256;

  return { ok: true, token, cask, unsupported };
}
