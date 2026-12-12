import { describe, expect, it } from 'vitest';
import {
  detectSsoGate,
  parseGeneratedFilePathsFromDocument,
  parseHiddenFileDiffReasonsFromDocument,
  parsePrMetadataFromDocument,
  parseReviewThreadsFromDocument,
} from '../src/adapter/htmlParser';

describe('parseHiddenFileDiffReasonsFromDocument', () => {
  it('honors explicit Load diff placeholders for large and generated files, not ordinary collapsed files', () => {
    const doc = new DOMParser().parseFromString(`
      <div class="file" data-tagsearch-path="dist/content.js">
        <div class="file-header" data-path="dist/content.js"></div>
        <include-fragment class="js-diff-entry-loader">
          <button class="js-diff-load" aria-describedby="hidden-diff-reason-content">Load diff</button>
          <p id="hidden-diff-reason-content">Large diffs are not rendered by default.</p>
        </include-fragment>
      </div>
      <div class="file" data-tagsearch-path="dist/background.js">
        <button class="load-diff-button" aria-describedby="hidden-diff-reason-background">Load diff</button>
        <p id="hidden-diff-reason-background">Some generated files are not rendered by default.</p>
      </div>
      <div class="file" data-path="src/app.ts" data-collapsed="true">
        <button class="js-details-target" aria-expanded="false">Toggle diff contents</button>
        <table class="diff-table"><tr><td>Source</td></tr></table>
      </div>
    `, 'text/html');
    expect([...parseHiddenFileDiffReasonsFromDocument(doc)]).toEqual([
      ['dist/content.js', 'Large diffs are not rendered by default.'],
      ['dist/background.js', 'Some generated files are not rendered by default.'],
    ]);
  });

  it('provides an explicit placeholder when GitHub omits the reason', () => {
    const doc = new DOMParser().parseFromString(`
      <div class="file" data-path="large.txt">
        <button data-telemetry-action="pull_requests.diff.load_file">Load diff</button>
      </div>
    `, 'text/html');
    expect(parseHiddenFileDiffReasonsFromDocument(doc).get('large.txt'))
      .toBe('Diff hidden by default on GitHub.');
  });
});

describe('parseGeneratedFilePathsFromDocument', () => {
  it('reads classic generated-file markers without guessing from filenames or collapsed state', () => {
    const doc = new DOMParser().parseFromString(`
      <div class="file" data-path="dist/app.js" data-generated="true"></div>
      <div class="file"><div class="file-header" data-path="generated/types.ts" data-generated="true"></div></div>
      <div class="file" data-path="dist/manual.js" data-generated="false"></div>
      <div class="file" data-path="package-lock.json" data-collapsed="true"></div>
    `, 'text/html');
    expect([...parseGeneratedFilePathsFromDocument(doc)]).toEqual([
      'dist/app.js',
      'generated/types.ts',
    ]);
  });

  it('reads generated diff entries from React payloads and ignores malformed scripts', () => {
    const doc = new DOMParser().parseFromString(`
      <script type="application/json">{"isGenerated":</script>
      <script type="application/json">${JSON.stringify({
        payload: {
          diffEntries: [
            { path: 'dist/new.js', isGenerated: true },
            { diffEntry: { path: 'generated/legacy.js', is_generated: true } },
            { path: 'dist/manual.js', isGenerated: false },
            { path: 'src/app.ts' },
          ],
        },
      })}</script>
    `, 'text/html');
    expect([...parseGeneratedFilePathsFromDocument(doc)]).toEqual([
      'dist/new.js',
      'generated/legacy.js',
    ]);
  });
});

describe('parsePrMetadataFromDocument', () => {
  it('extracts title, state, author, refs, SHAs, and CSRF token from GitHub PR HTML', () => {
    const html = `
      <!doctype html>
      <html>
        <head><meta name="csrf-token" content="meta-csrf-123" /></head>
        <body>
          <h1 class="gh-header-title"><bdi class="js-issue-title">Add ADO PR viewer</bdi></h1>
          <div class="gh-header-meta">
            <span class="State">Open</span>
            <a class="author">alice</a>
            <span class="base-ref">main</span>
            <span class="head-ref">feat/ado-view</span>
          </div>
          <div class="js-comment-body">Implements phase 1</div>
          <input type="hidden" name="head_sha" value="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" />
          <input type="hidden" name="base_sha" value="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" />
        </body>
      </html>
    `;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const meta = parsePrMetadataFromDocument(doc, 'dom');

    expect(meta.title).toBe('Add ADO PR viewer');
    expect(meta.state).toBe('open');
    expect(meta.author).toBe('alice');
    expect(meta.baseRef).toBe('main');
    expect(meta.headRef).toBe('feat/ado-view');
    expect(meta.headSha).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(meta.baseSha).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(meta.csrfToken).toBe('meta-csrf-123');
    expect(meta.descriptionText).toBe('Implements phase 1');
  });
});

describe('parseReviewThreadsFromDocument', () => {
  it('extracts review threads, resolved status, file path, and comments', () => {
    const html = `
      <div class="file" data-path="src/app.ts">
        <div class="review-thread-component" data-thread-id="t-1" data-resolved="false" data-line="42" data-side="right">
          <div class="review-comment" id="c-1">
            <a class="author">bob</a>
            <relative-time datetime="2026-12-09T10:00:00Z">just now</relative-time>
            <div class="comment-body">Please rename this variable.</div>
          </div>
          <div class="review-comment" id="c-2">
            <a class="author">alice</a>
            <div class="comment-body">Good catch, updated!</div>
          </div>
        </div>
      </div>
    `;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const threads = parseReviewThreadsFromDocument(doc);

    expect(threads).toHaveLength(1);
    expect(threads[0]).toEqual({
      id: 't-1',
      path: 'src/app.ts',
      line: 42,
      side: 'right',
      isResolved: false,
      comments: [
        {
          id: 'c-1',
          author: 'bob',
          body: 'Please rename this variable.',
          timestamp: '2026-12-09T10:00:00Z',
        },
        {
          id: 'c-2',
          author: 'alice',
          body: 'Good catch, updated!',
          timestamp: undefined,
        },
      ],
    });
  });
});

describe('detectSsoGate', () => {
  it('detects SSO header, 401/403 status, and SAML HTML interstitials', () => {
    expect(detectSsoGate(200, '', 'required; url=https://github.com/orgs/acme/sso')).toBe(true);
    expect(detectSsoGate(403, 'Forbidden')).toBe(true);
    expect(detectSsoGate(200, '<form action="/orgs/acme/sso">Single sign-on via SAML</form>')).toBe(true);
    expect(detectSsoGate(200, 'diff --git a/a b/a')).toBe(false);
  });

  it('does not treat diff or raw source containing SSO text and forms as an interstitial', () => {
    const source = '<form action="/orgs/acme/sso">Single sign-on via SAML</form>';
    expect(detectSsoGate(200, source, null, 'text/plain; charset=utf-8')).toBe(false);
    expect(detectSsoGate(200, `diff --git a/auth.html b/auth.html\n+${source}`)).toBe(false);
    expect(detectSsoGate(200, `<html><form>${source.replace(/</g, '&lt;')}</form></html>`, null, 'text/html'))
      .toBe(false);
  });

  it('still recognizes real SSO headers and HTML gates', () => {
    expect(detectSsoGate(200, 'diff --git a/a b/a', 'required; url=https://github.com/sso', 'text/plain'))
      .toBe(true);
    expect(detectSsoGate(200, '<!doctype html><title>Single sign-on to Acme</title><form></form>', null, 'text/html; charset=utf-8'))
      .toBe(true);
    expect(detectSsoGate(200, '<html><form action="/saml/consume"></form></html>', null, 'application/xhtml+xml'))
      .toBe(true);
  });
});
