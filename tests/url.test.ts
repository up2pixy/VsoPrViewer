import { describe, expect, it } from 'vitest';
import { normalizeOriginPattern, parsePrUrl } from '../src/adapter/url';

describe('parsePrUrl', () => {
  it('parses standard github.com PR URLs and subpaths', () => {
    expect(parsePrUrl('https://github.com/octocat/hello-world/pull/42/files')).toEqual({
      origin: 'https://github.com',
      owner: 'octocat',
      repo: 'hello-world',
      prNumber: 42,
      url: 'https://github.com/octocat/hello-world/pull/42',
    });
  });

  it('parses GitHub Enterprise Server and *.ghe.com PR URLs', () => {
    expect(parsePrUrl('https://contoso.ghe.com/team/service/pull/108/commits')).toEqual({
      origin: 'https://contoso.ghe.com',
      owner: 'team',
      repo: 'service',
      prNumber: 108,
      url: 'https://contoso.ghe.com/team/service/pull/108',
    });
  });

  it('returns null for non-PR URLs', () => {
    expect(parsePrUrl('https://github.com/octocat/hello-world/issues/42')).toBeNull();
    expect(parsePrUrl('https://github.com/octocat/hello-world/pulls')).toBeNull();
    expect(parsePrUrl('not-a-url')).toBeNull();
  });
});

describe('normalizeOriginPattern', () => {
  it('normalizes bare hostnames and URLs into MV3 match patterns', () => {
    expect(normalizeOriginPattern('github.mycompany.com')).toBe('https://github.mycompany.com/*');
    expect(normalizeOriginPattern('https://org.ghe.com/some/path')).toBe('https://org.ghe.com/*');
  });

  it('rejects non-HTTPS schemes and empty inputs', () => {
    expect(normalizeOriginPattern('http://insecure.local')).toBeNull();
    expect(normalizeOriginPattern('   ')).toBeNull();
  });
});
