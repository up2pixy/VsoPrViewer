import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearFileDiffCache,
  fetchRawFile,
  loadFileDiffContent,
  loadPrSnapshot,
  SsoSessionError,
} from '../src/adapter/githubSessionAdapter';
import { extractCommitShas } from '../src/adapter/htmlParser';
import type { DiffFile, PrContext, PrMetadata } from '../src/types/pr';

const CTX: PrContext = {
  origin: 'https://contoso.ghe.com',
  owner: 'team',
  repo: 'app',
  prNumber: 12,
  url: 'https://contoso.ghe.com/team/app/pull/12',
};

describe('loadPrSnapshot SSO detection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('loads diffs containing SAML and form source instead of reporting HTTP 200 as SSO', async () => {
    const diff = `diff --git a/auth.html b/auth.html
--- a/auth.html
+++ b/auth.html
@@ -1 +1 @@
-old
+<form action="/orgs/acme/sso">Single sign-on via SAML</form>
`;
    vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn().mockResolvedValue({
      ok: true, status: 200, text: diff, ssoHeader: null,
      contentType: 'text/plain; charset=utf-8', finalUrl: `${CTX.url}.diff`, durationMs: 1,
    }) } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      '<html><form action="/comment"></form><pre>Single sign-on via SAML</pre></html>',
      { status: 200, headers: { 'Content-Type': 'text/html' } }
    )));
    const snapshot = await loadPrSnapshot(CTX);
    expect(snapshot.ssoRequired).toBe(false);
    expect(snapshot.files).toHaveLength(1);
    expect(snapshot.files[0].path).toBe('auth.html');
    expect(snapshot.diagnostics.find((check) => check.name === 'Session Diff (.diff)')?.status)
      .toBe('ok');
  });
});

describe('generated files', () => {
  const diff = ['dist/app.js', 'src/app.ts'].map((path) => `
diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1 +1 @@
-old
+new
`).join('');

  afterEach(() => {
    clearFileDiffCache();
    vi.unstubAllGlobals();
  });

  it('honors fetched GitHub metadata, keeping generated files and stats but dropping their hunks', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => new Response(
      url.endsWith('.diff') ? diff : url.endsWith('/files')
        ? '<div class="file" data-path="dist/app.js" data-generated="true"></div>'
        : '',
      { status: 200 }
    ));
    vi.stubGlobal('fetch', fetchMock);
    const snapshot = await loadPrSnapshot(CTX);
    expect(snapshot.files[0]).toMatchObject({
      path: 'dist/app.js', isGenerated: true, additions: 1, deletions: 1, hunks: [],
    });
    expect(snapshot.files[1].isGenerated).toBeUndefined();
    expect(snapshot.files[1].hunks).toHaveLength(1);
  });

  it('suppresses a large-file placeholder even without generated metadata', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => new Response(
      url.endsWith('.diff') ? diff.replaceAll('dist/app.js', 'dist/content.js') : url.endsWith('/files')
        ? `<div class="file" data-tagsearch-path="dist/content.js">
            <button class="js-diff-load" aria-describedby="hidden-diff-reason">Load diff</button>
            <p id="hidden-diff-reason">Large diffs are not rendered by default.</p>
          </div>`
        : '',
      { status: 200 }
    )));
    const snapshot = await loadPrSnapshot(CTX);
    expect(snapshot.files[0]).toMatchObject({
      path: 'dist/content.js', additions: 1, deletions: 1, hunks: [],
      diffHiddenReason: 'Large diffs are not rendered by default.',
    });
    expect(snapshot.files[0].isGenerated).toBeUndefined();
    expect(snapshot.files[1].hunks).toHaveLength(1);
  });

  it.each([200, 500])('preserves live DOM metadata when fetched HTML has no marker (HTTP %s)', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) =>
      new Response(url.endsWith('.diff') ? diff : '', {
        status: url.endsWith('/files') ? status : 200,
      })
    ));
    const doc = new DOMParser().parseFromString(
      '<div class="file" data-path="dist/app.js" data-generated="true"></div>', 'text/html'
    );
    const snapshot = await loadPrSnapshot(CTX, doc);
    expect(snapshot.files[0].isGenerated).toBe(true);
    expect(snapshot.files[0].hunks).toEqual([]);
  });

  it('does not fetch or return cached contents when a file is marked generated', async () => {
    const metadata: PrMetadata = {
      title: 'Test', state: 'open', author: 'alice', baseRef: 'main', headRef: 'head',
      descriptionText: '', source: 'dom',
    };
    const file: DiffFile = {
      path: 'dist/app.js', status: 'modified', additions: 1, deletions: 1,
      isBinary: false, hunks: [],
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response('file content', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await loadFileDiffContent(CTX, metadata, file);
    fetchMock.mockClear();
    await expect(loadFileDiffContent(CTX, metadata, { ...file, isGenerated: true }))
      .rejects.toThrow('Generated file');
    await expect(loadFileDiffContent(CTX, metadata, {
      ...file, diffHiddenReason: 'Large diffs are not rendered by default.',
    })).rejects.toThrow('Large diffs are not rendered by default.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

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

  it('uses background content type to avoid treating raw HTML source as an SSO page', async () => {
    const content = '<html><form action="/sso">Single sign-on via SAML</form></html>';
    vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn().mockResolvedValue({
      ok: true, status: 200, text: content, ssoHeader: null, contentType: 'text/plain',
      finalUrl: `${CTX.origin}/team/app/raw/main/auth.html`, durationMs: 1,
    }) } });
    expect((await fetchRawFile(CTX, 'main', 'auth.html')).content).toBe(content);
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
