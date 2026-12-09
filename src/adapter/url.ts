import type { PrContext } from '../types/pr';

const PR_PATH_REGEX = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/;

/**
 * Parses a GitHub or GitHub Enterprise pull request URL into a PrContext.
 * Returns null if the URL does not point to a pull request page.
 */
export function parsePrUrl(rawUrl: string): PrContext | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const match = PR_PATH_REGEX.exec(parsed.pathname);
  if (!match) {
    return null;
  }

  const [, owner, repo, prNumStr] = match;
  const prNumber = Number.parseInt(prNumStr, 10);
  if (!Number.isFinite(prNumber) || prNumber <= 0) {
    return null;
  }

  return {
    origin: parsed.origin,
    owner,
    repo,
    prNumber,
    url: `${parsed.origin}/${owner}/${repo}/pull/${prNumber}`,
  };
}

export function normalizeOriginPattern(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') {
      return null;
    }
    return `${parsed.origin}/*`;
  } catch {
    return null;
  }
}
