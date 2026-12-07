import { MupError } from '../core/errors.js';
import type { GithubInput, ReleaseAsset, ReleaseInfo } from './types.js';

const OWNER_REPO_RE = /^[A-Za-z0-9_.-]+$/;
const MAX_API_BODY = 2 * 1024 * 1024;

function invalid(input: string, why: string): never {
  throw new MupError(2, 'cannot parse GitHub input "' + input + '": ' + why, {
    hint: 'expected owner/repo, https://github.com/owner/repo, a release page, or a release asset URL',
  });
}

export function parseGithubInput(raw: string): GithubInput {
  const input = raw.trim();
  if (input.length === 0) invalid(raw, 'empty input');

  if (input.indexOf('://') >= 0) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      invalid(raw, 'not a valid URL');
    }
    if (url.protocol !== 'https:') invalid(raw, 'only https://github.com URLs are supported');
    if (url.hostname.toLowerCase() !== 'github.com') invalid(raw, 'only github.com is supported');
    let segments: string[];
    try {
      segments = url.pathname.split('/').filter((part) => part.length > 0).map((part) => decodeURIComponent(part));
    } catch {
      invalid(raw, 'malformed percent-encoding');
    }
    if (segments.length < 2) invalid(raw, 'missing owner/repo');
    const owner = segments[0];
    const repoRaw = segments[1];
    const repo = repoRaw.replace(/\.git$/i, '');
    if (!OWNER_REPO_RE.test(owner) || !OWNER_REPO_RE.test(repo)) invalid(raw, 'invalid owner or repository name');
    const rest = segments.slice(2);
    if (rest.length === 0) return { owner, repo };
    if (rest[0] !== 'releases') invalid(raw, 'unexpected path after owner/repo');
    if (rest.length === 1) return { owner, repo };
    if (rest[1] === 'latest' && rest.length === 2) return { owner, repo };
    if (rest[1] === 'tag') {
      if (rest.length !== 3) invalid(raw, 'expected /releases/tag/<tag>');
      return { owner, repo, tag: rest[2] };
    }
    if (rest[1] === 'latest' && rest[2] === 'download') {
      if (rest.length !== 4) invalid(raw, 'expected /releases/latest/download/<asset>');
      return { owner, repo, asset: rest[3] };
    }
    if (rest[1] === 'download') {
      if (rest.length !== 4) invalid(raw, 'expected /releases/download/<tag>/<asset>');
      return { owner, repo, tag: rest[2], asset: rest[3] };
    }
    invalid(raw, 'unsupported releases path');
  }

  if (/^(git@|ssh:)/i.test(input) || input.indexOf(':') >= 0) {
    invalid(raw, 'ssh and git URLs are not supported');
  }
  const parts = input.split('/');
  if (parts.length !== 2) invalid(raw, 'expected owner/repo');
  if (!OWNER_REPO_RE.test(parts[0]) || !OWNER_REPO_RE.test(parts[1])) {
    invalid(raw, 'invalid owner or repository name');
  }
  return { owner: parts[0], repo: parts[1].replace(/\.git$/i, '') };
}

export interface FetchReleaseOptions {
  version: string;
  token?: string;
  fetchImpl?: typeof fetch;
  verbose?: boolean;
  warn?: (message: string) => void;
}

function headersFor(token: string | undefined, version: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'mup-gen/' + version,
  };
  if (token !== undefined && token.length > 0) headers.Authorization = 'Bearer ' + token;
  return headers;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRelease(raw: unknown, endpoint: string): ReleaseInfo {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new MupError(4, 'GitHub API returned a non-object JSON body', { reason: endpoint });
  }
  const obj = raw as Record<string, unknown>;
  const assetsRaw = obj.assets;
  if (!Array.isArray(assetsRaw)) {
    throw new MupError(4, 'GitHub API response has no assets array', { reason: endpoint });
  }
  const assets: ReleaseAsset[] = [];
  for (const entry of assetsRaw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.name !== 'string' || typeof item.browser_download_url !== 'string') continue;
    const digest = typeof item.digest === 'string' ? item.digest : null;
    const contentType = typeof item.content_type === 'string' ? item.content_type : null;
    assets.push({
      name: item.name,
      size: typeof item.size === 'number' ? item.size : 0,
      browser_download_url: item.browser_download_url,
      digest,
      content_type: contentType,
    });
  }
  return {
    tag_name: typeof obj.tag_name === 'string' ? obj.tag_name : '',
    body: typeof obj.body === 'string' ? obj.body : null,
    target_commitish: typeof obj.target_commitish === 'string' ? obj.target_commitish : null,
    html_url: typeof obj.html_url === 'string' ? obj.html_url : null,
    assets,
  };
}

export async function fetchRelease(input: GithubInput, opts: FetchReleaseOptions): Promise<ReleaseInfo> {
  const tag = input.tag;
  const endpoint = tag === undefined
    ? 'https://api.github.com/repos/' + input.owner + '/' + input.repo + '/releases/latest'
    : 'https://api.github.com/repos/' + input.owner + '/' + input.repo + '/releases/tags/' + encodeURIComponent(tag);
  const fetchImpl = opts.fetchImpl ?? fetch;
  let attempt = 0;
  let lastError: unknown = null;
  while (attempt < 2) {
    attempt += 1;
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        headers: headersFor(opts.token, opts.version),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      lastError = err;
      if (attempt < 2) {
        await sleep(500);
        continue;
      }
      throw new MupError(4, 'cannot reach GitHub API', {
        reason: err instanceof Error ? err.message : String(err),
        hint: 'check the network connection and retry',
      });
    }
    if (response.status === 404) {
      const label = input.owner + '/' + input.repo + (tag === undefined ? '' : '@' + tag);
      throw new MupError(3, 'release not found: ' + label, {
        hint: tag === undefined
          ? 'the repository may have no latest release (drafts and prereleases are not returned); pass --tag'
          : 'check the tag name; private repositories need MUP_GEN_GITHUB_TOKEN',
      });
    }
    if (response.status === 403 || response.status === 429) {
      if (response.headers.get('x-ratelimit-remaining') === '0') {
        throw new MupError(4, 'GitHub API rate limit exceeded', {
          hint: 'set MUP_GEN_GITHUB_TOKEN (or GITHUB_TOKEN / GH_TOKEN) and retry',
        });
      }
    }
    if (response.status >= 500) {
      lastError = new Error('HTTP ' + response.status);
      if (attempt < 2) {
        await sleep(500);
        continue;
      }
      throw new MupError(4, 'GitHub API request failed with HTTP ' + response.status, { reason: endpoint });
    }
    if (!response.ok) {
      throw new MupError(4, 'GitHub API request failed with HTTP ' + response.status, { reason: endpoint });
    }
    const remaining = Number(response.headers.get('x-ratelimit-remaining'));
    if (Number.isFinite(remaining) && remaining > 0 && remaining < 5) {
      opts.warn?.('warning: GitHub API rate limit is nearly exhausted (' + remaining + ' requests left)');
    }
    let text: string;
    try {
      text = await response.text();
    } catch (err) {
      throw new MupError(4, 'cannot read the GitHub API response', {
        reason: err instanceof Error ? err.message : String(err),
      });
    }
    if (text.length > MAX_API_BODY) {
      throw new MupError(4, 'GitHub API response is unexpectedly large', { reason: endpoint });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new MupError(4, 'GitHub API returned malformed JSON', { reason: endpoint });
    }
    return parseRelease(parsed, endpoint);
  }
  throw new MupError(4, 'GitHub API request failed', {
    reason: lastError instanceof Error ? lastError.message : String(lastError ?? 'unknown error'),
  });
}

export function releaseLabel(input: GithubInput, tag: string | undefined): string {
  return input.owner + '/' + input.repo + (tag === undefined ? '' : '@' + tag);
}
