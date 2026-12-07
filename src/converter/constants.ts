/**
 * Fixed download header strings for converted cask url_specs (t40).
 *
 * Homebrew casks express download headers through url_specs entries such as
 * {user_agent: ':browser'} or {user_agent: ':fake'}. mup needs a single,
 * deterministic value per pseudo-symbol so official-source manifests stay
 * reproducible across conversions (no timestamps or live values).
 */

/** ':browser' - a representative desktop Chrome user agent. */
export const USER_AGENT_BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** ':fake' - a representative desktop Safari user agent. */
export const USER_AGENT_FAKE =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15';

/**
 * Release ordering note: official-source manifests that carry
 * artifact.headers must not be published until the client that honors them
 * (platform/download.ts headers support) has shipped. The converter and the
 * client are versioned together, but the mup-packages sync workflow must only
 * regenerate its source/ tree after the headers-aware client release.
 */
