import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchRawFile, SsoSessionError } from '../src/adapter/githubSessionAdapter';
import { extractCommitShas } from '../src/adapter/htmlParser';
import type { PrContext } from '../src/types/pr';

const CTX: PrContext = {
  origin: 'https://contoso.ghe.com',
  owner: 'team',
  repo: 'app',
  prNumber: 12,
  url: 'https://contoso.ghe.com/team/app/pull/12',
};

describe('fetchRawFile', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('routes through background SESSION_FETCH and preserves slashes in refs and paths', async () => {
    const sendMessage = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: 'export const x = 1;\n',
      ssoHeader: null,
      finalUrl: 'https://raw.contoso.ghe.com/team/app/feat/v2/src/my%20file.ts?token=abc',
      durationMs: 42,
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const res = await fetchRawFile(CTX, 'feat/v2', 'src/my file.ts');
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'SESSION_FETCH',
      url: 'https://contoso.ghe.com/team/app/raw/feat/v2/src/my%20file.ts',
    });
    expect(res.content).toBe('export const x = 1;\n');
    expect(res.durationMs).toBe(42);
  });

  it('throws SsoSessionError when background fetch reports X-GitHub-SSO required', async () => {
    const sendMessage = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      text: 'SSO required',
      ssoHeader: 'required; url=https://contoso.ghe.com/sso',
      finalUrl: 'https://contoso.ghe.com/team/app/raw/main/README.md',
      durationMs: 15,
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    await expect(fetchRawFile(CTX, 'main', 'README.md')).rejects.toBeInstanceOf(SsoSessionError);
  });
});

describe('extractCommitShas', () => {
  it('falls back to /blob/{sha}/ links when hidden inputs are absent', () => {
    const html = `
      <a href="https://contoso.ghe.com/team/app/blob/1234567890abcdef1234567890abcdef12345678/src/index.ts">
        View file
      </a>
    `;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(extractCommitShas(doc).headSha).toBe('1234567890abcdef1234567890abcdef12345678');
  });
});
