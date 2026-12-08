/**
 * Cask -> mup manifest mapping (docs/cask-conversion.md sections 3 and 4).
 *
 * Pure functions only: no I/O, no network. The caller (index.ts) owns reading
 * input, writing output and reporting. Every "must" rule from the spec that
 * applies to the P0 schema is implemented here; unsupported upstream features
 * are recorded in manifest.unsupported[] instead of being dropped silently.
 */

import path from 'node:path';
import type { Artifact, Manifest, ManifestOs, ManifestUninstall, ManifestUpdate, UnsupportedFeature } from '../types.js';
import { checkManifest } from '../core/manifest.js';
import {
  applyLanguageVariation,
  archOfUrl,
  mergeVariant,
  selectVariant,
  variantKeyArch,
} from './variants.js';
import type { CaskObject, ConvertOptions, ConvertedPackage, DownloadFormat } from './types.js';
import { asString, isRecord, record, toArray } from './types.js';
import { USER_AGENT_BROWSER, USER_AGENT_FAKE } from './constants.js';

export const CONVERTER_NAME = 'mup-cask-convert';
export const CONVERTER_VERSION = '1.0.0';
export const CONVERTER_PROTOCOL = 2;
export const DEFAULT_INSTALL_DIR = '~/Applications';
export const UPSTREAM_API = 'https://formulae.brew.sh/api/cask/';

interface Feature {
  feature: string;
  reason: string;
}

const ARTIFACT_REASONS: Record<string, string> = {
  binary: 'P0 不安装 binary（CLI 可执行文件）',
  command_wrapper: 'Homebrew 命令包装，mup 不安装 CLI 包装',
  manpage: 'P0 不安装 man 手册',
  bash_completion: 'P0 不安装 shell 补全',
  zsh_completion: 'P0 不安装 shell 补全',
  fish_completion: 'P0 不安装 shell 补全',
  generate_completions_from_executable: 'P0 不运行程序生成补全',
  font: 'P0 不安装字体',
  colorpicker: 'P0 不安装颜色选择器插件',
  qlplugin: 'P0 不安装 Quick Look 插件',
  mdimporter: 'P0 不安装 Spotlight 导入器',
  prefpane: 'P0 不安装偏好设置面板',
  screen_saver: 'P0 不安装屏幕保护',
  input_method: 'P0 不安装输入法',
  keyboard_layout: 'P0 不安装键盘布局',
  service: 'P0 不安装服务菜单项',
  audio_unit_plugin: 'P0 不安装 AU 插件',
  vst_plugin: 'P0 不安装 VST 插件',
  vst3_plugin: 'P0 不安装 VST3 插件',
  dictionary: 'P0 不安装词典',
  suite: 'P0 不安装多应用套件',
  installer: 'P0 不支持自定义安装脚本',
  app_image: 'P0 不支持 AppImage',
  preflight_steps: 'P0 不执行安装前步骤',
  postflight_steps: 'P0 不执行安装后步骤',
  uninstall_preflight_steps: 'P0 不执行卸载前步骤',
  uninstall_postflight_steps: 'P0 不执行卸载后步骤',
};

const ARTIFACT_KEYS = new Set([
  'app',
  'pkg',
  'uninstall',
  'target',
  'binary',
  'command_wrapper',
  'manpage',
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
  'uninstall_preflight_steps',
  'uninstall_postflight_steps',
]);

export interface AppEntry {
  path: string;
  target?: string;
}

interface ArtifactScan {
  apps: AppEntry[];
  pkgFiles: string[];
  uninstallItems: unknown[];
  features: Feature[];
}

export interface MapResult {
  status: 'ok' | 'skipped' | 'failed';
  reason?: string;
  package: ConvertedPackage;
}

function basenameOf(value: string): string {
  const trimmed = value.replace(/\/+$/, '');
  const index = trimmed.lastIndexOf('/');
  return index === -1 ? trimmed : trimmed.slice(index + 1);
}

function normalizeVersion(raw: unknown): { version?: string; build?: string; error?: string } {
  const value = asString(raw);
  if (value === undefined) return { error: 'version is missing' };
  const trimmed = value.trim();
  if (trimmed === '') return { error: 'version is empty' };
  const comma = trimmed.indexOf(',');
  if (comma === -1) return { version: trimmed };
  const main = trimmed.slice(0, comma).trim();
  const build = trimmed.slice(comma + 1).trim();
  if (main === '') return { error: 'version is empty before the build suffix' };
  return build === '' ? { version: main } : { version: main, build };
}

function normalizeSha256(raw: unknown): { sha256?: string; noCheck: boolean; error?: string } {
  if (raw === undefined || raw === null) return { noCheck: true };
  if (typeof raw !== 'string') return { noCheck: true };
  const value = raw.trim();
  if (value === '') return { noCheck: true };
  if (value.toLowerCase() === 'no_check') return { noCheck: true };
  const lower = value.toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(lower)) {
    return { noCheck: false, error: 'sha256 must be 64 lowercase hex characters' };
  }
  return { sha256: lower, noCheck: false };
}

/** Optional url -> format overrides (docs 4.7 suggestion, no HEAD needed). */
export function formatFromHints(
  url: string,
  hints: Record<string, string> | undefined,
): DownloadFormat | null {
  if (hints === undefined) return null;
  const hint = hints[url];
  if (hint === 'dmg' || hint === 'zip' || hint === 'tar' || hint === 'pkg' || hint === 'iso') return hint;
  return null;
}

/** Container format inferred from the URL suffix (docs 4.7); null = unknown. */
export function inferDownloadFormat(url: string): DownloadFormat | null {
  const cleaned = url.split(/[?#]/)[0].toLowerCase();
  if (cleaned.endsWith('.dmg')) return 'dmg';
  if (cleaned.endsWith('.iso')) return 'iso';
  if (cleaned.endsWith('.zip')) return 'zip';
  if (cleaned.endsWith('.pkg')) return 'pkg';
  if (cleaned.endsWith('.appimage')) return null;
  if (/\.(tar\.gz|tgz|tar\.bz2|tar\.xz|tar)$/.test(cleaned)) return 'tar';
  return null;
}

/** Header keys a manifest artifact may carry (schema artifact.headers). */
export interface HttpHeaderMap {
  'user-agent'?: string;
  referer?: string;
}

const SUPPORTED_URL_SPEC_KEYS = new Set(['user_agent', 'referer', 'container']);

/**
 * Normalize a cask `container` value (docs 4.7: container inference) into a
 * DownloadFormat. Compressed tar variants all collapse to 'tar': BSD tar -xf
 * auto-detects gzip/bzip2/xz, so the client does not need to distinguish them.
 */
export function normalizeContainer(raw: unknown): DownloadFormat | null {
  if (typeof raw !== 'string') return null;
  switch (raw.toLowerCase().trim()) {
    case 'dmg':
    case 'iso':
    case 'zip':
    case 'pkg':
      return raw.toLowerCase().trim() as DownloadFormat;
    case 'tar':
    case 'tar.gz':
    case 'tgz':
    case 'tar.bz2':
    case 'tar.xz':
    case 'gzip':
    case 'bzip2':
    case 'xz':
      return 'tar';
    default:
      return null;
  }
}

/**
 * Resolve container inference: cask top-level `container` first, then
 * url_specs.container (docs 4.7). Returns null when neither names a format
 * the P0 client can unpack.
 */
export function containerFormatOf(cask: CaskObject, urlSpecs: unknown): DownloadFormat | null {
  const fromCask = normalizeContainer(cask.container);
  if (fromCask !== null) return fromCask;
  if (isRecord(urlSpecs)) return normalizeContainer(urlSpecs.container);
  return null;
}

/**
 * Translate cask url_specs into manifest artifact.headers (t40).
 * Only user_agent/referer are expressible; any other key stays a blocker so
 * nothing is silently dropped. ':browser' and ':fake' map to the fixed
 * constants in constants.ts; a concrete UA string passes through unchanged.
 */
export function extractHttpHeaders(urlSpecs: unknown): {
  headers?: HttpHeaderMap;
  unsupportedKeys: string[];
} {
  if (!isRecord(urlSpecs)) return { unsupportedKeys: [] };
  const unsupportedKeys: string[] = [];
  const headers: HttpHeaderMap = {};
  for (const key of Object.keys(urlSpecs)) {
    if (!SUPPORTED_URL_SPEC_KEYS.has(key)) {
      unsupportedKeys.push(key);
      continue;
    }
    if (key === 'container') continue; // consumed by containerFormatOf
    const raw = urlSpecs[key];
    if (key === 'user_agent') {
      if (typeof raw !== 'string') {
        unsupportedKeys.push(key);
        continue;
      }
      const trimmed = raw.trim();
      if (trimmed === ':browser') headers['user-agent'] = USER_AGENT_BROWSER;
      else if (trimmed === ':fake') headers['user-agent'] = USER_AGENT_FAKE;
      else if (trimmed !== '') headers['user-agent'] = trimmed;
      else unsupportedKeys.push(key);
    } else {
      // referer: 'homebrew-cask' or a concrete URL string both pass through.
      if (typeof raw !== 'string' || raw.trim() === '') {
        unsupportedKeys.push(key);
        continue;
      }
      headers.referer = raw;
    }
  }
  return {
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    unsupportedKeys,
  };
}

function manifestUrlForToken(token: string): string {
  return UPSTREAM_API + encodeURIComponent(token) + '.json';
}

function appEntryOf(value: unknown): AppEntry | undefined {
  if (typeof value === 'string') return { path: value };
  if (isRecord(value)) {
    const target = asString(value.target);
    const candidate = asString(value.path) ?? target;
    if (candidate === undefined) return undefined;
    return target === undefined ? { path: candidate } : { path: candidate, target };
  }
  return undefined;
}

function scanArtifacts(artifacts: unknown): ArtifactScan {
  const scan: ArtifactScan = { apps: [], pkgFiles: [], uninstallItems: [], features: [] };
  if (!Array.isArray(artifacts)) return scan;
  for (const item of artifacts) {
    if (!isRecord(item)) continue;
    const topTarget = asString(item.target);
    if ('app' in item) {
      for (const entry of toArray(item.app as unknown)) {
        const app = appEntryOf(entry);
        if (app === undefined) continue;
        if (app.target === undefined && topTarget !== undefined) app.target = topTarget;
        scan.apps.push(app);
      }
    }
    if ('pkg' in item) {
      for (const entry of asStringList(item.pkg)) scan.pkgFiles.push(entry);
    }
    if ('uninstall' in item) scan.uninstallItems.push(item.uninstall);
    for (const key of Object.keys(item)) {
      if (key === 'app' || key === 'pkg' || key === 'uninstall' || key === 'target') continue;
      if (!ARTIFACT_KEYS.has(key)) continue;
      const reason = ARTIFACT_REASONS[key] ?? 'P0 不支持该 artifact 类型';
      scan.features.push({ feature: 'artifact:' + key, reason });
    }
  }
  return scan;
}

function asStringList(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

interface UninstallInfo {
  bundleIds: string[];
  pkgReceipts: string[];
  features: Feature[];
}

function collectUninstall(raw: unknown, extraItems: unknown[]): UninstallInfo {
  const info: UninstallInfo = { bundleIds: [], pkgReceipts: [], features: [] };
  const items = [...extraItems, ...toArray(raw)];
  for (const item of items) {
    if (!isRecord(item)) continue;
    for (const [key, value] of Object.entries(item)) {
      if (key === 'quit') {
        for (const entry of asStringList(value)) {
          if (entry.includes('.')) {
            if (!info.bundleIds.includes(entry)) info.bundleIds.push(entry);
          } else {
            info.features.push({
              feature: 'uninstall:quit',
              reason: '跳过非 bundleId 的 quit 值: ' + entry,
            });
          }
        }
      } else if (key === 'launchctl') {
        const labels = asStringList(value);
        info.features.push({
          feature: 'uninstall:launchctl',
          reason: 'P0 不执行 launchctl 操作: ' + (labels.length > 0 ? labels.join(', ') : '(empty)'),
        });
      } else if (key === 'pkgutil') {
        for (const entry of asStringList(value)) {
          if (!info.pkgReceipts.includes(entry)) info.pkgReceipts.push(entry);
        }
        info.features.push({ feature: 'uninstall:pkgutil', reason: 'P0 remove 不执行 pkgutil forget' });
      } else {
        info.features.push({ feature: 'uninstall:' + key, reason: 'P0 不支持该卸载动作' });
      }
    }
  }
  return info;
}

const ALLOWED_LIBRARY_PREFIXES = ['/Library/Caches', '/Library/Application Support', '/Library/Preferences'];
const UNSAFE_ABSOLUTE_PREFIXES = ['/System', '/usr', '/bin', '/sbin', '/etc', '/Applications'];

function isSafePurgePath(candidate: string): boolean {
  if (candidate === '' ) return false;
  if (candidate.split('/').includes('..')) return false;
  if (candidate === '~' || candidate.startsWith('~/')) return true;
  if (!candidate.startsWith('/')) return false;
  if (candidate === '/') return false;
  for (const prefix of UNSAFE_ABSOLUTE_PREFIXES) {
    if (candidate === prefix || candidate.startsWith(prefix + '/')) return false;
  }
  if (candidate.startsWith('/Library/')) {
    return ALLOWED_LIBRARY_PREFIXES.some(
      (prefix) => candidate === prefix || candidate.startsWith(prefix + '/'),
    );
  }
  return true;
}

interface ZapInfo {
  paths: string[];
  trash?: boolean;
  features: Feature[];
}

function collectZap(raw: unknown, bundleName: string | undefined): ZapInfo {
  const info: ZapInfo = { paths: [], features: [] };
  const items = toArray(raw);
  const rawPaths: string[] = [];
  let sawTrash = false;
  let sawRmdir = false;
  for (const item of items) {
    if (!isRecord(item)) continue;
    for (const [key, value] of Object.entries(item)) {
      if (key === 'trash' || key === 'rmdir') {
        if (key === 'trash') sawTrash = true;
        else sawRmdir = true;
        for (const entry of asStringList(value)) rawPaths.push(entry);
      } else if (key === 'launchctl') {
        const labels = asStringList(value);
        info.features.push({
          feature: 'zap:launchctl',
          reason: 'P0 不执行 launchctl 操作: ' + (labels.length > 0 ? labels.join(', ') : '(empty)'),
        });
      } else {
        info.features.push({ feature: 'zap:' + key, reason: 'P0 不支持该清理动作' });
      }
    }
  }
  const appPath = bundleName === undefined ? undefined : '~/Applications/' + bundleName;
  for (const rawPath of rawPaths) {
    if (rawPath === '') continue;
    if (appPath !== undefined && rawPath === appPath) continue;
    const safe = isSafePurgePath(rawPath);
    if (!safe) {
      info.features.push({ feature: 'zap:unsafe-path', reason: '丢弃不安全路径 ' + rawPath });
      continue;
    }
    // V9 rejects wildcard paths (the P0 client never expands them), so a cask
    // zap entry such as /Library/Caches/com.google.SoftwareUpdate.* is dropped
    // and reported as unsupported rather than emitted as an invalid manifest.
    if (rawPath.includes('*') || rawPath.includes('?')) {
      info.features.push({ feature: 'zap:wildcard', reason: '丢弃含通配符的路径 ' + rawPath });
      continue;
    }
    if (!info.paths.includes(rawPath)) info.paths.push(rawPath);
  }
  if (info.paths.length > 200) {
    info.paths = info.paths.slice(0, 200);
    info.features.push({ feature: 'zap:truncated', reason: '清理路径超过 200 条，已截断' });
  }
  if (sawTrash) info.trash = true;
  else if (sawRmdir) info.trash = false;
  return info;
}

interface OsConstraint {
  min?: string;
  max?: string;
  exact?: string;
}

function majorFromValue(value: unknown): string | undefined {
  const text = asString(value);
  if (text === undefined) return undefined;
  const match = /(\d+)/.exec(text);
  return match ? match[1] : undefined;
}

function lowerMajor(current: string | undefined, candidate: string): string {
  if (current === undefined) return candidate;
  return Number(candidate) < Number(current) ? candidate : current;
}

function higherMajor(current: string | undefined, candidate: string): string {
  if (current === undefined) return candidate;
  return Number(candidate) > Number(current) ? candidate : current;
}

function applyMacosOperand(op: string | undefined, operand: unknown, acc: OsConstraint): void {
  const major = majorFromValue(operand);
  if (major === undefined) return;
  if (op === '<=') {
    acc.max = higherMajor(acc.max, major);
  } else if (op === '==') {
    acc.exact = major;
    acc.min = lowerMajor(acc.min, major);
  } else {
    acc.min = lowerMajor(acc.min, major);
  }
}

function applyMacosValue(value: unknown, acc: OsConstraint): void {
  if (typeof value === 'string') {
    const match = /^(>=|<=|==|>|<)?\s*(\d+(?:\.\d+)*)$/.exec(value.trim());
    if (match) {
      const major = match[2].split('.')[0];
      applyMacosOperand(match[1], major, acc);
      return;
    }
    applyMacosOperand(undefined, value, acc);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) applyMacosValue(entry, acc);
    return;
  }
  if (isRecord(value)) {
    for (const [op, inner] of Object.entries(value)) {
      if (Array.isArray(inner)) {
        for (const entry of inner) applyMacosOperand(op, entry, acc);
      } else {
        applyMacosOperand(op, inner, acc);
      }
    }
  }
}

function extractOsConstraints(dependsOn: unknown): OsConstraint {
  const acc: OsConstraint = {};
  const values = Array.isArray(dependsOn) ? dependsOn : [dependsOn];
  for (const entry of values) {
    if (!isRecord(entry)) continue;
    applyMacosValue(entry.macos, acc);
    const maximum = entry.maximum_macos;
    if (maximum !== undefined) applyMacosOperand('<=', maximum, acc);
  }
  return acc;
}

function dependsArch(dependsOn: unknown): string[] {
  const values = Array.isArray(dependsOn) ? dependsOn : [dependsOn];
  const archs: string[] = [];
  for (const entry of values) {
    if (!isRecord(entry)) continue;
    for (const arch of asStringList(entry.arch)) archs.push(arch);
  }
  return archs;
}

function dependencyFeatures(dependsOn: unknown): Feature[] {
  const features: Feature[] = [];
  const values = Array.isArray(dependsOn) ? dependsOn : [dependsOn];
  for (const entry of values) {
    if (!isRecord(entry)) continue;
    for (const key of ['cask', 'formula'] as const) {
      const names = asStringList(entry[key]);
      if (names.length > 0) {
        features.push({ feature: 'depends:' + key, reason: 'mup 不处理 ' + key + ' 依赖: ' + names.join(', ') });
      }
    }
  }
  return features;
}

function conflictFeatures(conflicts: unknown): Feature[] {
  if (!isRecord(conflicts)) return [];
  const parts: string[] = [];
  for (const [key, value] of Object.entries(conflicts)) {
    const names = asStringList(value);
    if (names.length > 0) parts.push(key + ': ' + names.join(', '));
  }
  if (parts.length === 0) return [];
  return [{ feature: 'conflicts_with', reason: 'declares upstream conflicts: ' + parts.join('; ') + ' (not enforced by mup)' }];
}

function dedupeFeatures(features: Feature[]): Feature[] {
  const seen = new Set<string>();
  const out: Feature[] = [];
  for (const entry of features) {
    const key = entry.feature + '\u0000' + entry.reason;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  out.sort((left, right) => {
    if (left.feature !== right.feature) return left.feature < right.feature ? -1 : 1;
    return left.reason < right.reason ? -1 : left.reason > right.reason ? 1 : 0;
  });
  return out;
}

function buildNotes(parts: string[], caveats: unknown): string {
  const notes = parts.filter((part) => part !== '');
  const caveatText = asString(caveats);
  if (caveatText !== undefined && caveatText.trim() !== '') {
    const trimmed = caveatText.trim();
    notes.push(trimmed.length > 500 ? trimmed.slice(0, 500) + '...' : trimmed);
  }
  let joined = notes.join('; ');
  if (joined.length > 1000) joined = joined.slice(0, 997) + '...';
  return joined;
}

function manifestName(cask: CaskObject, id: string): { name: string; aliases: string[] } {
  const names = asStringList(cask.name);
  const name = names.length > 0 && names[0].trim() !== '' ? names[0] : id;
  return { name, aliases: names.slice(1) };
}

function homepageOf(cask: CaskObject): string | undefined {
  const homepage = asString(cask.homepage);
  if (homepage === undefined) return undefined;
  try {
    const parsed = new URL(homepage);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? homepage : undefined;
  } catch {
    return undefined;
  }
}

function unsupportedFeatureList(features: Feature[]): UnsupportedFeature[] {
  return dedupeFeatures(features).map((entry) => ({ feature: entry.feature, reason: entry.reason }));
}

export interface MapInput {
  token: string;
  id: string;
  cask: CaskObject;
  options: ConvertOptions;
}

/** Convert one cask to a manifest; never throws for cask content problems. */
export function mapCask(input: MapInput): MapResult {
  const { token, id, cask, options } = input;
  const features: Feature[] = [];
  const selection = selectVariant(cask.variations, options.arch, options.macos);
  for (const key of selection.unknownKeys) {
    features.push({ feature: 'variation:' + key, reason: '未知变体键，已忽略' });
  }
  const variations = record(cask.variations);
  const base = selection.key === null ? cask : mergeVariant(cask, variations[selection.key]);
  const applied = applyLanguageVariation(base);
  const effective = applied.merged;
  const variantLabel = selection.key === null ? 'base' : selection.key;

  const failed = (reason: string): MapResult => ({
    status: 'failed',
    reason,
    package: {
      token,
      id,
      status: 'failed',
      reason,
      variant: variantLabel,
      unsupported: [],
    },
  });
  const skipped = (reason: string): MapResult => ({
    status: 'skipped',
    reason,
    package: {
      token,
      id,
      status: 'skipped',
      reason,
      variant: variantLabel,
      unsupported: [...new Set(features.map((entry) => entry.feature))].sort(),
    },
  });

  if (effective.disabled === true) return skipped('disabled');
  if (effective.deprecated === true) return skipped('deprecated');

  const versionInfo = normalizeVersion(effective.version);
  if (versionInfo.version === undefined) return failed('invalid-version: ' + (versionInfo.error ?? 'unknown'));

  const shaInfo = normalizeSha256(effective.sha256);
  if (shaInfo.error !== undefined) return failed('invalid-sha256: ' + shaInfo.error);

  const url = asString(effective.url);
  if (url === undefined || url.trim() === '') return failed('missing-url');
  let scheme: string;
  try {
    scheme = new URL(url).protocol;
  } catch {
    return failed('invalid-url');
  }
  if (scheme !== 'https:' && scheme !== 'file:') return failed('insecure-url');

  const scan = scanArtifacts(effective.artifacts);
  const uninstall = collectUninstall(effective.uninstall, scan.uninstallItems);
  const bundleNameCandidate = scan.apps.length > 0 ? basenameOf(scan.apps[0].path) : undefined;
  const zap = collectZap(effective.zap, bundleNameCandidate);
  features.push(...scan.features, ...uninstall.features, ...zap.features);
  features.push(...dependencyFeatures(effective.depends_on));
  features.push(...conflictFeatures(effective.conflicts_with));

  const urlSpecs = effective.url_specs;
  const headerResult = extractHttpHeaders(urlSpecs);
  if (headerResult.unsupportedKeys.length > 0) {
    features.push({
      feature: 'url_specs',
      reason: 'P0 不支持 url_specs 字段: ' + headerResult.unsupportedKeys.join(', ') + '，已排除该包',
    });
  }
  if (Array.isArray(effective.rename) && effective.rename.length > 0) {
    features.push({ feature: 'rename', reason: 'P0 不支持安装时重命名' });
  }
  if (Array.isArray(effective.language_variations) || applied.language !== undefined) {
    features.push({
      feature: 'language',
      reason: '只生成默认语言 ' + (applied.language ?? 'default'),
    });
  }

  for (const pkgFile of scan.pkgFiles) {
    features.push({ feature: 'artifact:pkg', reason: 'P0 不支持 pkg 安装: ' + pkgFile });
  }
  let unsupported = dedupeFeatures(features);
  let unsupportedNames = [...new Set(unsupported.map((entry) => entry.feature))].sort();

  if (headerResult.unsupportedKeys.length > 0) {
    return { status: 'skipped', reason: 'url_specs-unsupported', package: {
      token, id, status: 'skipped', reason: 'url_specs-unsupported', variant: variantLabel, unsupported: unsupportedNames,
    } };
  }

  if (scan.apps.length === 0) {
    return { status: 'skipped', reason: 'no-app-artifact', package: {
      token, id, status: 'skipped', reason: 'no-app-artifact', variant: variantLabel, unsupported: unsupportedNames,
    } };
  }
  if (scan.apps.length >= 3) {
    return { status: 'skipped', reason: 'multi-app-suite', package: {
      token, id, status: 'skipped', reason: 'multi-app-suite', variant: variantLabel, unsupported: unsupportedNames,
    } };
  }
  const primaryApp = scan.apps[0];
  const bundleName = basenameOf(primaryApp.path);
  if (!bundleName.toLowerCase().endsWith('.app')) {
    return failed('invalid-app-artifact: ' + primaryApp.path);
  }
  for (const extra of scan.apps.slice(1)) {
    features.push({
      feature: 'artifact:app',
      reason: '附加应用 ' + basenameOf(extra.path) + '，P0 只安装主应用',
    });
  }
  const caskTarget = primaryApp.target;
  if (
    caskTarget !== undefined &&
    !caskTarget.startsWith('/Applications') &&
    !caskTarget.startsWith('~/Applications')
  ) {
    features.push({
      feature: 'artifact:app',
      reason: '上游目标 ' + caskTarget + '，mup 安装到 ~/Applications',
    });
  }
  // Recompute after the multi-app / relocated-target notes were appended above.
  unsupported = dedupeFeatures(features);
  unsupportedNames = [...new Set(unsupported.map((entry) => entry.feature))].sort();

  const osInfo = extractOsConstraints(effective.depends_on);
  const archDeps = dependsArch(effective.depends_on);
  if (archDeps.length > 0 && !archDeps.includes(options.arch) && !archDeps.includes('universal')) {
    return { status: 'skipped', reason: 'arch-mismatch', package: {
      token, id, status: 'skipped', reason: 'arch-mismatch', variant: variantLabel, unsupported: unsupportedNames,
    } };
  }

  const urlArch = archOfUrl(url);
  const variantArch = selection.key === null ? null : variantKeyArch(selection.key);
  const effectiveArch = variantArch ?? urlArch;
  if (effectiveArch !== 'universal' && effectiveArch !== 'unknown' && effectiveArch !== options.arch) {
    return { status: 'skipped', reason: 'arch-mismatch', package: {
      token, id, status: 'skipped', reason: 'arch-mismatch', variant: variantLabel, unsupported: unsupportedNames,
    } };
  }

  const strategy = effective.auto_updates === true ? 'self' : shaInfo.sha256 !== undefined ? 'managed' : 'manual';
  const hintedFormat = formatFromHints(url, options.formatHints);
  // Container inference order (t40 / docs 4.7): explicit --format-hints, then
  // the cask container/url_specs.container field, then the URL suffix. The
  // build-source CI probe still resolves extension-less URLs via HEAD.
  const format = hintedFormat ?? containerFormatOf(effective, urlSpecs) ?? inferDownloadFormat(url);
  if (format === null) {
    // The download container is part of the install contract: without it the
    // install engine cannot decide between dmg/zip handling (docs 4.7).
    return failed('unknown-format: cannot infer download container from url (add --format-hints or a container field)');
  }
  if (format === 'pkg') {
    // A pkg download with an app artifact is contradictory; never fake it.
    return failed('invalid-artifact: pkg download with app artifact');
  }

  const { name, aliases } = manifestName(effective, id);
  const notes = buildNotes([
    versionInfo.build === undefined ? '' : 'build: ' + versionInfo.build,
    asString(effective.bundle_version) === undefined ? '' : 'bundle_version: ' + asString(effective.bundle_version),
    asString(effective.bundle_short_version) === undefined ? '' : 'bundle_short_version: ' + asString(effective.bundle_short_version),
    aliases.length > 0 ? 'aliases: ' + aliases.join(', ') : '',
    applied.language === undefined ? '' : 'language: ' + applied.language,
    shaInfo.noCheck ? '未校验（上游 no_check）' : '',
    osInfo.exact === undefined ? '' : '上游要求精确 macOS ' + osInfo.exact,
    token !== id ? 'token: ' + token : '',
  ], effective.caveats);

  const os: ManifestOs = {};
  if (osInfo.min !== undefined) os.min = osInfo.min;
  if (osInfo.max !== undefined) os.max = osInfo.max;

  const artifact: Artifact = {
    type: 'app',
    format,
    url,
    arch: [effectiveArch === 'universal' || effectiveArch === 'unknown' ? 'universal' : effectiveArch],
    bundleName,
    install: {
      scope: 'user',
      dir: DEFAULT_INSTALL_DIR,
      target: bundleName,
    },
  };
  if (shaInfo.sha256 !== undefined) artifact.sha256 = shaInfo.sha256;
  if (uninstall.bundleIds.length > 0) artifact.bundleId = uninstall.bundleIds[0];
  // Download headers from url_specs (t40); the https client sends them, file://
  // ignores them. Release note: publish official sources only after the
  // headers-aware client ships (constants.ts).
  if (headerResult.headers !== undefined) artifact.headers = headerResult.headers;

  const update: ManifestUpdate = { strategy };
  const uninstallField: ManifestUninstall = {};
  if (uninstall.bundleIds.length > 0) uninstallField.bundleIds = [...uninstall.bundleIds];
  if (uninstall.pkgReceipts.length > 0) uninstallField.pkgReceipts = [...uninstall.pkgReceipts];

  const manifest: Manifest = {
    schemaVersion: 1,
    id,
    name,
    version: versionInfo.version,
    artifacts: [artifact],
    upstream: {
      source: 'homebrew-cask',
      ref: token,
      url: manifestUrlForToken(token),
      syncedAt: options.now,
    },
    update,
    unsupported: unsupportedFeatureList(features),
    provenance: {
      converter: { name: CONVERTER_NAME, version: CONVERTER_VERSION, protocol: CONVERTER_PROTOCOL },
      convertedAt: options.now,
    },
  };
  const description = asString(effective.desc);
  if (description !== undefined && description.trim() !== '') manifest.description = description;
  const homepage = homepageOf(effective);
  if (homepage !== undefined) manifest.homepage = homepage;
  if (Object.keys(os).length > 0) manifest.os = os;
  if (Object.keys(uninstallField).length > 0) manifest.uninstall = uninstallField;
  if (zap.paths.length > 0 || zap.trash !== undefined) {
    manifest.purge = { paths: zap.paths };
    if (zap.trash !== undefined) manifest.purge.trash = zap.trash;
  }
  if (notes !== '') manifest.notes = notes;

  const home = options.home ?? process.env.HOME ?? '/Users/unknown';
  const issues = checkManifest(manifest, {
    manifestPath: 'manifests/' + id + '.json',
    home,
  });
  if (issues.length > 0) {
    const first = issues[0];
    return {
      status: 'failed',
      reason: 'invalid-manifest: ' + first.rule + ' ' + first.detail,
      package: {
        token,
        id,
        status: 'failed',
        reason: 'invalid-manifest: ' + first.rule + ' ' + first.detail,
        variant: variantLabel,
        unsupported: unsupportedNames,
      },
    };
  }

  return {
    status: 'ok',
    package: {
      token,
      id,
      status: 'ok',
      version: versionInfo.version,
      format,
      variant: variantLabel,
      unsupported: unsupportedNames,
      manifest,
      language: applied.language,
    },
  };
}
