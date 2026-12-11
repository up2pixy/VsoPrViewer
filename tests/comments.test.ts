import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { computeDiffPosition, parseUnifiedDiff } from '../src/adapter/diffParser';
import {
  extractGeneralCommentForm,
  extractInlineCommentForm,
  mergeReviewThreads,
  parseConversationCommentsFromDocument,
  parseReviewThreadsFromDocument,
} from '../src/adapter/htmlParser';
import {
  createGeneralPrComment,
  createInlineComment,
  replyToReviewThread,
  toggleResolveThread,
} from '../src/adapter/githubSessionAdapter';
import {
  getSelectedLineRange,
  resolveCommentLineRange,
} from '../src/content/codemirror/threadWidgets';
import type { PrSnapshot, ReviewThread } from '../src/types/pr';

const MULTI_HUNK_DIFF = `diff --git a/src/example.ts b/src/example.ts
--- a/src/example.ts
+++ b/src/example.ts
@@ -1,3 +1,4 @@
 line1
-oldLine2
+newLine2
+newLine3
 line3
@@ -20,2 +21,3 @@
 line20
+added22
 line21
`;

describe('computeDiffPosition', () => {
  it('computes 1-based GitHub diff positions across multiple hunks', () => {
    const [file] = parseUnifiedDiff(MULTI_HUNK_DIFF);
    expect(computeDiffPosition(file, 1, 'right')).toBe(1);
    expect(computeDiffPosition(file, 2, 'left')).toBe(2);
    expect(computeDiffPosition(file, 2, 'right')).toBe(3);
    expect(computeDiffPosition(file, 3, 'right')).toBe(4);
    expect(computeDiffPosition(file, 4, 'right')).toBe(5);
    // Hunk 2 header is position 6, so line 21 right = 7, added line 22 right = 8
    expect(computeDiffPosition(file, 21, 'right')).toBe(7);
    expect(computeDiffPosition(file, 22, 'right')).toBe(8);
    expect(computeDiffPosition(file, 99, 'right')).toBeNull();
  });
});

describe('GitHub /files and /pull HTML comment parsing', () => {
  it('extracts threads from classic /files diff tables using .file-header[data-path] and preceding row line numbers', () => {
    const html = `
      <div class="file">
        <div class="file-header" data-path="packages/app/index.ts"></div>
        <div class="js-file-content">
          <table class="diff-table">
            <tbody>
              <tr data-hunk="abc">
                <td class="blob-num js-blob-lnum" data-line-number="10"></td>
                <td class="blob-num js-blob-rnum" data-line-number="12"></td>
                <td class="blob-code">const x = 1;</td>
              </tr>
              <tr class="inline-comments js-inline-comments-container">
                <td colspan="3">
                  <div class="review-thread-component" data-thread-id="PRRT_1" data-resolved="false">
                    <div class="review-comment" id="r999">
                      <a class="author">bob</a>
                      <relative-time datetime="2026-12-09T12:00:00Z">now</relative-time>
                      <div class="comment-body">Consider naming this clearer.</div>
                    </div>
                    <form class="js-new-comment-form" action="/org/repo/pull/5/review_comment/create" method="post">
                      <input type="hidden" name="authenticity_token" value="reply-csrf-1" />
                      <input type="hidden" name="in_reply_to" value="999" />
                    </form>
                    <form action="/org/repo/pull/5/review_threads/PRRT_1/resolve" method="post">
                      <input type="hidden" name="authenticity_token" value="resolve-csrf-1" />
                    </form>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const threads = parseReviewThreadsFromDocument(doc, 'https://contoso.ghe.com');

    expect(threads).toHaveLength(1);
    expect(threads[0].path).toBe('packages/app/index.ts');
    expect(threads[0].line).toBe(12);
    expect(threads[0].side).toBe('right');
    expect(threads[0].replyForm).toEqual({
      action: 'https://contoso.ghe.com/org/repo/pull/5/review_comment/create',
      method: 'POST',
      fields: {
        authenticity_token: 'reply-csrf-1',
        in_reply_to: '999',
      },
    });
    expect(threads[0].resolveForm).toEqual({
      action: 'https://contoso.ghe.com/org/repo/pull/5/review_threads/PRRT_1/resolve',
      method: 'POST',
      fields: {
        authenticity_token: 'resolve-csrf-1',
      },
    });
  });

  it('extracts embedded JSON reviewThreads and merges duplicates preserving form tokens', () => {
    const jsonDoc = new DOMParser().parseFromString(
      `<script type="application/json">${JSON.stringify({
        payload: {
          reviewThreads: [
            {
              id: 'PRRT_2',
              path: 'src/util.ts',
              line: 25,
              diffSide: 'RIGHT',
              isResolved: false,
              comments: [
                {
                  databaseId: 555,
                  author: { login: 'carol' },
                  bodyText: 'Nice cleanup!',
                  createdAt: '2026-12-09T11:00:00Z',
                },
              ],
            },
          ],
        },
      })}</script>`,
      'text/html'
    );

    const jsonThreads = parseReviewThreadsFromDocument(jsonDoc, 'https://github.com');
    expect(jsonThreads).toHaveLength(1);
    expect(jsonThreads[0]).toMatchObject({
      id: 'PRRT_2',
      path: 'src/util.ts',
      line: 25,
      side: 'right',
    });

    const domThreadWithForm: ReviewThread = {
      id: 'dom-t',
      path: 'src/util.ts',
      line: null,
      isResolved: false,
      comments: [{ id: 'discussion_r555', author: 'carol', body: 'Nice cleanup!' }],
      replyForm: {
        action: 'https://github.com/o/r/pull/1/review_comment/create',
        method: 'POST',
        fields: { authenticity_token: 'tok-555' },
      },
    };

    const merged = mergeReviewThreads([jsonThreads, [domThreadWithForm]]);
    expect(merged).toHaveLength(1);
    expect(merged[0].line).toBe(25);
    expect(merged[0].replyForm?.fields['authenticity_token']).toBe('tok-555');
  });

  it('extracts conversation comments, general comment form, and template inline comment form', () => {
    const html = `
      <div id="pullrequest-100" class="timeline-comment js-comment">
        <a class="author">author</a>
        <div class="comment-body">PR body should be skipped</div>
      </div>
      <div id="issuecomment-200" class="timeline-comment js-comment">
        <a class="author">dave</a>
        <relative-time datetime="2026-12-09T13:00:00Z">1m ago</relative-time>
        <div class="comment-body">LGTM overall!</div>
      </div>
      <form class="js-new-comment-form" action="/org/repo/issue_comments" method="post">
        <input type="hidden" name="authenticity_token" value="gen-csrf" />
        <input type="hidden" name="issue" value="5" />
      </form>
      <template id="inline-tpl">
        <form action="/org/repo/pull/5/review_comment/create" method="post">
          <input type="hidden" name="authenticity_token" value="inline-csrf" />
        </form>
      </template>
    `;
    const doc = new DOMParser().parseFromString(html, 'text/html');

    const conv = parseConversationCommentsFromDocument(doc);
    expect(conv).toEqual([
      {
        id: 'issuecomment-200',
        author: 'dave',
        body: 'LGTM overall!',
        timestamp: '2026-12-09T13:00:00Z',
      },
    ]);

    expect(extractGeneralCommentForm(doc, 'https://github.com')).toEqual({
      action: 'https://github.com/org/repo/issue_comments',
      method: 'POST',
      fields: { authenticity_token: 'gen-csrf', issue: '5' },
    });

    expect(extractInlineCommentForm(doc, 'https://github.com')).toEqual({
      action: 'https://github.com/org/repo/pull/5/review_comment/create',
      method: 'POST',
      fields: { authenticity_token: 'inline-csrf' },
    });
  });
});

describe('comment write actions via browser session', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('submits createInlineComment, replyToReviewThread, toggleResolveThread, and createGeneralPrComment with CSRF tokens', async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return {
          ok: false,
          status: 404,
          text: async () => '',
          headers: new Headers(),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '{"ok":true}',
        headers: new Headers(),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const [file] = parseUnifiedDiff(MULTI_HUNK_DIFF);
    const snapshot: PrSnapshot = {
      context: {
        origin: 'https://contoso.ghe.com',
        owner: 'org',
        repo: 'repo',
        prNumber: 5,
        url: 'https://contoso.ghe.com/org/repo/pull/5',
      },
      metadata: {
        title: 'Test PR',
        state: 'open',
        author: 'alice',
        baseRef: 'main',
        headRef: 'feat',
        baseSha: '1111111111111111111111111111111111111111',
        headSha: '2222222222222222222222222222222222222222',
        descriptionText: '',
        source: 'dom',
      },
      files: [file],
      threads: [],
      conversationComments: [],
      inlineCommentForm: {
        action: 'https://contoso.ghe.com/org/repo/pull/5/review_comment/create',
        method: 'POST',
        fields: { authenticity_token: 'inline-tok' },
      },
      generalCommentForm: {
        action: 'https://contoso.ghe.com/org/repo/issue_comments',
        method: 'POST',
        fields: { authenticity_token: 'gen-tok', issue: '5' },
      },
      ssoRequired: false,
      diagnostics: [],
      loadedAt: '2026-12-09T13:00:00Z',
    };

    await createInlineComment(snapshot, {
      file,
      line: 2,
      side: 'right',
      body: 'Inline comment text',
    });

    const postCall = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
    expect(postCall?.[0]).toBe('https://contoso.ghe.com/org/repo/pull/5/review_comment/create');
    const fd = postCall?.[1]?.body as FormData;
    expect(fd.get('authenticity_token')).toBe('inline-tok');
    expect(fd.get('comment[body]')).toBe('Inline comment text');
    expect(fd.get('path')).toBe('src/example.ts');
    expect(fd.get('line')).toBe('2');
    expect(fd.get('side')).toBe('right');
    expect(fd.get('position')).toBe('3');
    expect(fd.get('single_comment')).toBe('1');

    await createInlineComment(snapshot, {
      file,
      line: 3,
      startLine: 1,
      side: 'right',
      body: 'Multi-line comment text',
    });

    const multiPost = fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST')[1];
    const multiFd = multiPost?.[1]?.body as FormData;
    expect(multiFd.get('line')).toBe('3');
    expect(multiFd.get('start_line')).toBe('1');
    expect(multiFd.get('start_side')).toBe('right');
    expect(multiFd.get('side')).toBe('right');
    expect(multiFd.get('position')).toBe('4');

    const thread: ReviewThread = {
      id: 't1',
      path: 'src/example.ts',
      line: 2,
      isResolved: false,
      comments: [{ id: 'r1', author: 'bob', body: 'hi' }],
      replyForm: {
        action: 'https://contoso.ghe.com/org/repo/pull/5/review_comment/create',
        method: 'POST',
        fields: { authenticity_token: 'reply-tok', in_reply_to: '1' },
      },
      resolveForm: {
        action: 'https://contoso.ghe.com/org/repo/pull/5/review_threads/t1/resolve',
        method: 'POST',
        fields: { authenticity_token: 'res-tok' },
      },
    };

    await replyToReviewThread(thread, 'Reply body');
    await toggleResolveThread(thread);
    await createGeneralPrComment(snapshot, 'General comment');

    const postUrls = fetchMock.mock.calls
      .filter((c) => c[1]?.method === 'POST')
      .map((c) => c[0]);
    expect(postUrls).toEqual([
      'https://contoso.ghe.com/org/repo/pull/5/review_comment/create',
      'https://contoso.ghe.com/org/repo/pull/5/review_comment/create',
      'https://contoso.ghe.com/org/repo/pull/5/review_comment/create',
      'https://contoso.ghe.com/org/repo/pull/5/review_threads/t1/resolve',
      'https://contoso.ghe.com/org/repo/issue_comments',
    ]);
  });
});

describe('multi-line selection range resolution', () => {
  it('excludes trailing column-0 line when dragging selection past a newline', () => {
    const doc = 'line 1\nline 2\nline 3\nline 4';
    // Select from start of line 2 (offset 7) to start of line 4 (offset 21)
    const state = EditorState.create({
      doc,
      selection: { anchor: 7, head: 21 },
    });
    expect(getSelectedLineRange(state)).toEqual({ startLine: 2, endLine: 3 });
  });

  it('associates + click inside a multi-line selection with the full range, and outside clicks with that single line', () => {
    const sel = { startLine: 10, endLine: 15 };
    expect(resolveCommentLineRange(15, sel, null, false)).toEqual({ startLine: 10, endLine: 15 });
    expect(resolveCommentLineRange(12, sel, null, false)).toEqual({ startLine: 10, endLine: 15 });
    expect(resolveCommentLineRange(30, sel, null, false)).toEqual({ startLine: 30, endLine: 30 });
    expect(resolveCommentLineRange(18, null, { startLine: 10, endLine: 10 }, true)).toEqual({
      startLine: 10,
      endLine: 18,
    });
  });
});
