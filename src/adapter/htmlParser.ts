import type {
  ConversationComment,
  FormActionData,
  PrMetadata,
  PrState,
  ReviewComment,
  ReviewThread,
} from '../types/pr';

function cleanText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

export function parseGeneratedFilePathsFromDocument(doc: Document): Set<string> {
  const paths = new Set<string>();
  for (const element of doc.querySelectorAll('[data-generated="true"]')) {
    const file = element.closest('.file') ?? element;
    const path =
      element.getAttribute('data-path') ??
      file.getAttribute('data-path') ??
      file.querySelector('[data-path]')?.getAttribute('data-path') ??
      file.querySelector('[data-tagsearch-path]')?.getAttribute('data-tagsearch-path');
    if (path) paths.add(path);
  }

  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.path === 'string' && (obj.isGenerated === true || obj.is_generated === true)) {
      paths.add(obj.path);
    }
    Object.values(obj).forEach(visit);
  };

  for (const script of doc.querySelectorAll('script[type="application/json"]')) {
    const text = script.textContent;
    if (!text || (!text.includes('isGenerated') && !text.includes('is_generated'))) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      // Non-payload scripts may contain malformed JSON.
      continue;
    }
    visit(payload);
  }
  return paths;
}

export function parseHiddenFileDiffReasonsFromDocument(doc: Document): Map<string, string> {
  const reasons = new Map<string, string>();
  for (const file of doc.querySelectorAll('.file')) {
    const loadButton = file.querySelector(
      '.js-diff-load, .load-diff-button, [data-telemetry-action="pull_requests.diff.load_file"]'
    );
    if (!loadButton) continue;
    const path =
      file.getAttribute('data-path') ??
      file.getAttribute('data-tagsearch-path') ??
      file.querySelector('[data-path]')?.getAttribute('data-path');
    if (!path) continue;
    const descriptionIds = loadButton.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
    const description = descriptionIds
      .map((id) => cleanText(doc.getElementById(id)?.textContent))
      .filter(Boolean)
      .join(' ');
    reasons.set(path, description || 'Diff hidden by default on GitHub.');
  }
  return reasons;
}

function parseStateText(raw: string): PrState {
  const lower = raw.toLowerCase();
  if (lower.includes('draft')) return 'draft';
  if (lower.includes('merged')) return 'merged';
  if (lower.includes('closed')) return 'closed';
  if (lower.includes('open')) return 'open';
  return 'unknown';
}

function resolveActionUrl(rawAction: string | null, origin?: string): string | null {
  if (!rawAction) return null;
  const trimmed = rawAction.trim();
  if (!trimmed) return null;
  try {
    if (origin) {
      return new URL(trimmed, origin).toString();
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

/**
 * Extracts a form's action URL, HTTP method, and all hidden/default input fields
 * (including Rails per-form authenticity_token).
 */
export function extractFormData(
  form: HTMLFormElement | null,
  origin?: string
): FormActionData | undefined {
  if (!form) return undefined;
  const action = resolveActionUrl(form.getAttribute('action'), origin);
  if (!action) return undefined;

  const fields: Record<string, string> = {};
  const inputs = form.querySelectorAll<HTMLInputElement>(
    'input[type="hidden"][name], input[name="authenticity_token"]'
  );
  inputs.forEach((input) => {
    if (input.name) {
      fields[input.name] = input.value;
    }
  });

  const method = (fields['_method'] || form.getAttribute('method') || 'POST').toUpperCase();
  return { action, method, fields };
}

/**
 * Extracts PR metadata from a GitHub PR Document (live DOM or parsed HTML).
 * Supports both classic GitHub PR markup and newer React/Primer layouts.
 */
export function parsePrMetadataFromDocument(
  doc: Document,
  source: 'dom' | 'fetched-html' = 'dom'
): PrMetadata {
  const titleEl =
    doc.querySelector('.js-issue-title') ??
    doc.querySelector('[data-testid="issue-title"]') ??
    doc.querySelector('h1 bdi') ??
    doc.querySelector('h1');

  const rawTitle = cleanText(titleEl?.textContent) || cleanText(doc.title.replace(/\s*by\s+.*$/, ''));

  const stateEl =
    doc.querySelector('.gh-header-meta .State') ??
    doc.querySelector('[data-testid="state-label"]') ??
    doc.querySelector('.State');
  const state = parseStateText(cleanText(stateEl?.textContent));

  const authorEl =
    doc.querySelector('.gh-header-meta .author') ??
    doc.querySelector('[data-testid="pr-author"]') ??
    doc.querySelector('.timeline-comment-header .author');
  const author = cleanText(authorEl?.textContent) || 'unknown';

  const baseRefEl =
    doc.querySelector('.base-ref') ??
    doc.querySelector('[data-testid="base-ref"]');
  const headRefEl =
    doc.querySelector('.head-ref') ??
    doc.querySelector('[data-testid="head-ref"]');

  const baseRef = cleanText(baseRefEl?.textContent) || 'main';
  const headRef = cleanText(headRefEl?.textContent) || 'head';

  const descriptionEl =
    doc.querySelector('.js-comment-body') ??
    doc.querySelector('[data-testid="issue-body"] .markdown-body') ??
    doc.querySelector('.comment-body');
  const descriptionText = (descriptionEl?.textContent ?? '').trim();

  const csrfInput = doc.querySelector<HTMLInputElement>('input[name="authenticity_token"]');
  const csrfMeta = doc.querySelector<HTMLMetaElement>('meta[name="csrf-token"]');
  const csrfToken = csrfInput?.value || csrfMeta?.content || undefined;

  const { baseSha, headSha } = extractCommitShas(doc);

  return {
    title: rawTitle || 'Pull Request',
    state,
    author,
    baseRef,
    headRef,
    baseSha,
    headSha,
    descriptionText,
    csrfToken,
    source,
  };
}

/**
 * Attempts to find base/head commit SHAs from GitHub's embedded DOM attributes or JSON scripts.
 */
export function extractCommitShas(doc: Document): { baseSha?: string; headSha?: string } {
  let baseSha: string | undefined;
  let headSha: string | undefined;

  // Classic GitHub hidden inputs on PR files/review forms
  const headOidInput =
    doc.querySelector<HTMLInputElement>('input[name="head_sha"]') ??
    doc.querySelector<HTMLInputElement>('input[name="comparison_end_oid"]');
  const baseOidInput =
    doc.querySelector<HTMLInputElement>('input[name="base_sha"]') ??
    doc.querySelector<HTMLInputElement>('input[name="comparison_start_oid"]');

  if (headOidInput?.value) headSha = headOidInput.value;
  if (baseOidInput?.value) baseSha = baseOidInput.value;

  // Data attributes sometimes present on PR diff/review wrappers
  if (!headSha) {
    headSha =
      doc.querySelector<HTMLElement>('[data-head-sha]')?.getAttribute('data-head-sha') ?? undefined;
  }
  if (!baseSha) {
    baseSha =
      doc.querySelector<HTMLElement>('[data-base-sha]')?.getAttribute('data-base-sha') ?? undefined;
  }

  // Embedded JSON payloads (GitHub React / Primer pages)
  if (!headSha || !baseSha) {
    const scripts = doc.querySelectorAll('script[type="application/json"]');
    for (const script of scripts) {
      const text = script.textContent;
      if (!text) continue;
      if (!headSha) {
        const headMatch =
          /"head_?sha"\s*:\s*"([0-9a-f]{7,40})"/i.exec(text) ??
          /"head(?:Commit|Ref)?Oid"\s*:\s*"([0-9a-f]{7,40})"/i.exec(text);
        if (headMatch) headSha = headMatch[1];
      }
      if (!baseSha) {
        const baseMatch =
          /"base_?sha"\s*:\s*"([0-9a-f]{7,40})"/i.exec(text) ??
          /"base(?:Commit|Ref)?Oid"\s*:\s*"([0-9a-f]{7,40})"/i.exec(text);
        if (baseMatch) baseSha = baseMatch[1];
      }
      if (headSha && baseSha) break;
    }
  }

  // Fallback: /compare/{base}...{head} links in DOM
  if (!baseSha || !headSha) {
    const compareLinks = doc.querySelectorAll<HTMLAnchorElement>('a[href*="/compare/"]');
    for (const link of compareLinks) {
      const match = /\/compare\/([0-9a-f]{7,40})\.\.\.([0-9a-f]{7,40})/i.exec(link.href);
      if (match) {
        if (!baseSha) baseSha = match[1];
        if (!headSha) headSha = match[2];
        break;
      }
    }
  }

  // Fallback: /blob/{40-char-sha}/ "View file" links on PR /files page
  if (!headSha) {
    const blobLinks = doc.querySelectorAll<HTMLAnchorElement>('a[href*="/blob/"]');
    for (const link of blobLinks) {
      const match = /\/blob\/([0-9a-f]{40})\//i.exec(link.href);
      if (match) {
        headSha = match[1];
        break;
      }
    }
  }

  // Fallback: commit links in the PR timeline
  if (!headSha) {
    const commitLinks = Array.from(
      doc.querySelectorAll<HTMLAnchorElement>('a[href*="/commits/"]')
    );
    for (let i = commitLinks.length - 1; i >= 0; i--) {
      const match = /\/commits\/([0-9a-f]{40})(?:[/?#]|$)/.exec(commitLinks[i].href);
      if (match) {
        headSha = match[1];
        break;
      }
    }
  }

  return { baseSha, headSha };
}

function normalizeSide(raw: string | null | undefined): 'left' | 'right' | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower === 'left' || lower === 'deletion' || lower === 'old') return 'left';
  if (lower === 'right' || lower === 'addition' || lower === 'new') return 'right';
  return undefined;
}

function parseLineAndSideFromRow(tr: Element | null): {
  line: number | null;
  side?: 'left' | 'right';
} {
  if (!tr) return { line: null };

  const rightCell = tr.querySelector<HTMLElement>(
    'td.js-blob-rnum[data-line-number], td[data-split-side="right"][data-line-number]'
  );
  const leftCell = tr.querySelector<HTMLElement>(
    'td.js-blob-lnum[data-line-number], td[data-split-side="left"][data-line-number]'
  );

  const rightVal = rightCell?.getAttribute('data-line-number');
  if (rightVal && /^\d+$/.test(rightVal)) {
    return { line: Number.parseInt(rightVal, 10), side: 'right' };
  }

  const leftVal = leftCell?.getAttribute('data-line-number');
  if (leftVal && /^\d+$/.test(leftVal)) {
    return { line: Number.parseInt(leftVal, 10), side: 'left' };
  }

  const anyCells = tr.querySelectorAll<HTMLElement>('td[data-line-number]');
  for (let i = anyCells.length - 1; i >= 0; i--) {
    const val = anyCells[i].getAttribute('data-line-number');
    if (val && /^\d+$/.test(val)) {
      return {
        line: Number.parseInt(val, 10),
        side: i === 0 && anyCells.length > 1 ? 'left' : 'right',
      };
    }
  }

  return { line: null };
}

function parseEmbeddedJsonThreads(doc: Document): ReviewThread[] {
  const threads: ReviewThread[] = [];
  const scripts = doc.querySelectorAll('script[type="application/json"]');

  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }

    const obj = node as Record<string, unknown>;
    const candidateArray =
      (Array.isArray(obj.reviewThreads) ? obj.reviewThreads : null) ??
      (Array.isArray(obj.pullRequestReviewThreads) ? obj.pullRequestReviewThreads : null) ??
      (obj.reviewThreads &&
      typeof obj.reviewThreads === 'object' &&
      Array.isArray((obj.reviewThreads as Record<string, unknown>).nodes)
        ? ((obj.reviewThreads as Record<string, unknown>).nodes as unknown[])
        : null);

    if (candidateArray) {
      for (const rawThread of candidateArray) {
        if (!rawThread || typeof rawThread !== 'object') continue;
        const t = rawThread as Record<string, unknown>;
        const path = typeof t.path === 'string' ? t.path : '';
        if (!path) continue;

        const rawComments = Array.isArray(t.comments)
          ? t.comments
          : t.comments &&
              typeof t.comments === 'object' &&
              Array.isArray((t.comments as Record<string, unknown>).nodes)
            ? ((t.comments as Record<string, unknown>).nodes as unknown[])
            : [];

        const comments: ReviewComment[] = [];
        for (const rawComment of rawComments) {
          if (!rawComment || typeof rawComment !== 'object') continue;
          const c = rawComment as Record<string, unknown>;
          const body =
            typeof c.bodyText === 'string'
              ? c.bodyText.trim()
              : typeof c.body === 'string'
                ? c.body.trim()
                : '';
          if (!body) continue;

          const authorObj = c.author as Record<string, unknown> | undefined;
          const author =
            typeof authorObj?.login === 'string'
              ? authorObj.login
              : typeof c.authorLogin === 'string'
                ? c.authorLogin
                : 'unknown';
          const id =
            typeof c.databaseId === 'number' || typeof c.databaseId === 'string'
              ? `r${c.databaseId}`
              : typeof c.id === 'string'
                ? c.id
                : `${path}-c${comments.length}`;
          const timestamp = typeof c.createdAt === 'string' ? c.createdAt : undefined;

          comments.push({ id, author, body, timestamp });
        }

        if (comments.length > 0) {
          const lineCandidate =
            typeof t.line === 'number'
              ? t.line
              : typeof t.originalLine === 'number'
                ? t.originalLine
                : null;
          const startLineCandidate =
            typeof t.startLine === 'number'
              ? t.startLine
              : typeof t.originalStartLine === 'number'
                ? t.originalStartLine
                : undefined;
          const side = normalizeSide(
            typeof t.diffSide === 'string'
              ? t.diffSide
              : typeof t.side === 'string'
                ? t.side
                : undefined
          );
          const parsedThread: ReviewThread = {
            id: typeof t.id === 'string' ? t.id : comments[0].id,
            path,
            line: lineCandidate,
            side,
            isResolved: Boolean(t.isResolved),
            isOutdated: Boolean(t.isOutdated) || undefined,
            comments,
          };
          if (
            startLineCandidate !== undefined &&
            lineCandidate !== null &&
            startLineCandidate < lineCandidate
          ) {
            parsedThread.startLine = startLineCandidate;
          }
          threads.push(parsedThread);
        }
      }
    }

    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') {
        visit(value);
      }
    }
  };

  scripts.forEach((script) => {
    const text = script.textContent;
    if (!text || (!text.includes('reviewThreads') && !text.includes('pullRequestReviewThreads'))) {
      return;
    }
    try {
      visit(JSON.parse(text));
    } catch {
      // Ignore malformed JSON scripts
    }
  });

  return threads;
}

/**
 * Extracts review threads and their comments (plus reply/resolve form actions) from a GitHub
 * PR /files page, conversation timeline, or embedded React JSON payload.
 */
export function parseReviewThreadsFromDocument(
  doc: Document,
  origin?: string
): ReviewThread[] {
  const threads: ReviewThread[] = [];
  const seenKeys = new Set<string>();

  const threadContainers = doc.querySelectorAll<HTMLElement>(
    '.review-thread-component, .js-resolvable-timeline-thread-container, [data-resolved]'
  );

  threadContainers.forEach((container, idx) => {
    const parentThread = container.parentElement?.closest(
      '.review-thread-component, .js-resolvable-timeline-thread-container'
    );
    if (parentThread && parentThread !== container) return;

    const replyFormEl = container.querySelector<HTMLFormElement>(
      'form[action*="review_comment"], form.js-new-comment-form'
    );
    const replyForm = extractFormData(replyFormEl, origin);

    const resolveFormEl = container.querySelector<HTMLFormElement>(
      'form[action*="/resolve"], form[action*="/unresolve"], form.js-resolvable-timeline-thread-form'
    );
    const resolveForm = extractFormData(resolveFormEl, origin);

    const isResolved =
      container.getAttribute('data-resolved') === 'true' ||
      container.classList.contains('is-resolved') ||
      Boolean(resolveForm?.action.includes('/unresolve'));

    const isOutdated =
      container.getAttribute('data-outdated') === 'true' ||
      /outdated/i.test(cleanText(container.querySelector('.Label')?.textContent));

    const fileContainer = container.closest<HTMLElement>('.file, [data-path]');
    const path =
      replyForm?.fields['path'] ||
      fileContainer?.getAttribute('data-path') ||
      fileContainer?.querySelector<HTMLElement>('.file-header[data-path]')?.getAttribute('data-path') ||
      fileContainer?.querySelector<HTMLElement>('[data-tagsearch-path]')?.getAttribute('data-tagsearch-path') ||
      cleanText(
        fileContainer?.querySelector('.file-info a[title]')?.getAttribute('title') ??
          container.querySelector('summary a, .file-info a')?.textContent
      ) ||
      'unknown';

    let line: number | null = null;
    let startLine: number | undefined;
    let side: 'left' | 'right' | undefined;

    if (replyForm?.fields['line'] && /^\d+$/.test(replyForm.fields['line'])) {
      line = Number.parseInt(replyForm.fields['line'], 10);
      side = normalizeSide(replyForm.fields['side']);
    }
    if (replyForm?.fields['start_line'] && /^\d+$/.test(replyForm.fields['start_line'])) {
      const parsedStart = Number.parseInt(replyForm.fields['start_line'], 10);
      if (line === null || parsedStart < line) {
        startLine = parsedStart;
      }
    }

    if (line === null) {
      const lineHost = container.hasAttribute('data-line')
        ? container
        : container.closest<HTMLElement>('[data-line]');
      const lineAttr = lineHost?.getAttribute('data-line');
      if (lineAttr && /^\d+$/.test(lineAttr)) {
        line = Number.parseInt(lineAttr, 10);
      }
      side =
        side ??
        normalizeSide(
          container.getAttribute('data-side') ??
            lineHost?.getAttribute('data-side') ??
            container.closest<HTMLElement>('[data-side]')?.getAttribute('data-side')
        );
    }

    if (line === null) {
      const inlineTr = container.closest('tr.inline-comments, tr.js-inline-comments-container');
      if (inlineTr) {
        let prev = inlineTr.previousElementSibling;
        while (prev && prev.classList.contains('inline-comments')) {
          prev = prev.previousElementSibling;
        }
        const fromPrev = parseLineAndSideFromRow(prev);
        line = fromPrev.line;
        side = side ?? fromPrev.side;
      }
    }

    if (line === null) {
      const miniDiffRows = container.querySelectorAll('.diff-table tr');
      for (let i = miniDiffRows.length - 1; i >= 0; i--) {
        const parsed = parseLineAndSideFromRow(miniDiffRows[i]);
        if (parsed.line !== null) {
          line = parsed.line;
          side = side ?? parsed.side;
          break;
        }
      }
    }

    const commentEls = container.querySelectorAll<HTMLElement>(
      '.review-comment, .js-comment'
    );

    const comments: ReviewComment[] = [];
    const seenCommentIds = new Set<string>();
    commentEls.forEach((commentEl, cIdx) => {
      const bodyEl = commentEl.querySelector('.comment-body, .js-comment-body');
      const body = (bodyEl?.textContent ?? '').trim();
      if (!body) return;

      const rawId = commentEl.id || `${idx}-c${cIdx}`;
      if (seenCommentIds.has(rawId)) return;
      seenCommentIds.add(rawId);

      const author =
        cleanText(commentEl.querySelector('.author')?.textContent) || 'unknown';
      const timeEl = commentEl.querySelector('relative-time, time');
      const timestamp =
        timeEl?.getAttribute('datetime') || cleanText(timeEl?.textContent) || undefined;

      comments.push({
        id: rawId,
        author,
        body,
        timestamp,
      });
    });

    if (comments.length > 0) {
      const threadId =
        container.getAttribute('data-thread-id') ||
        container.id ||
        comments[0].id ||
        `thread-${idx}`;
      const dedupeKey = comments[0].id.replace(/^discussion_/, '') || threadId;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);

      const thread: ReviewThread = {
        id: threadId,
        path,
        line,
        side,
        isResolved,
        comments,
      };
      if (startLine !== undefined && line !== null && startLine < line) {
        thread.startLine = startLine;
      }
      if (isOutdated) thread.isOutdated = true;
      if (replyForm) thread.replyForm = replyForm;
      if (resolveForm) thread.resolveForm = resolveForm;
      threads.push(thread);
    }
  });

  const jsonThreads = parseEmbeddedJsonThreads(doc);
  return mergeReviewThreads([threads, jsonThreads]);
}

function normalizeCommentKey(id: string): string {
  return id.replace(/^(?:discussion_r|discussion_|pullrequestreview-|r)/, '');
}

/**
 * Merges review threads extracted from multiple sources (live DOM, /files, /pull/{id}, JSON),
 * deduplicating by first comment ID or (path + line + author + body prefix) and preserving
 * the richest metadata and form tokens.
 */
export function mergeReviewThreads(lists: ReviewThread[][]): ReviewThread[] {
  const byKey = new Map<string, ReviewThread>();

  for (const list of lists) {
    for (const thread of list) {
      const firstComment = thread.comments[0];
      const key =
        firstComment?.id && /\d/.test(firstComment.id)
          ? `cid:${normalizeCommentKey(firstComment.id)}`
          : `loc:${thread.path}:${thread.line ?? ''}:${firstComment?.author ?? ''}:${firstComment?.body.slice(0, 60) ?? ''}`;

      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, thread);
        continue;
      }

      const merged: ReviewThread = {
        id: existing.id || thread.id,
        path: existing.path !== 'unknown' ? existing.path : thread.path,
        line: existing.line ?? thread.line,
        side: existing.side ?? thread.side,
        isResolved: existing.isResolved || thread.isResolved,
        comments:
          thread.comments.length > existing.comments.length ? thread.comments : existing.comments,
      };
      if (existing.startLine ?? thread.startLine) {
        merged.startLine = existing.startLine ?? thread.startLine;
      }
      if (existing.isOutdated || thread.isOutdated) merged.isOutdated = true;
      if (existing.replyForm ?? thread.replyForm) {
        merged.replyForm = existing.replyForm ?? thread.replyForm;
      }
      if (existing.resolveForm ?? thread.resolveForm) {
        merged.resolveForm = existing.resolveForm ?? thread.resolveForm;
      }
      byKey.set(key, merged);
    }
  }

  return Array.from(byKey.values());
}

/**
 * Extracts general PR conversation comments and review summaries from a PR Conversation document.
 */
export function parseConversationCommentsFromDocument(doc: Document): ConversationComment[] {
  const comments: ConversationComment[] = [];
  const seen = new Set<string>();

  const nodes = doc.querySelectorAll<HTMLElement>(
    '.timeline-comment.js-comment, [id^="issuecomment-"], [id^="pullrequestreview-"]'
  );

  nodes.forEach((el, idx) => {
    if (
      el.closest('.review-thread-component, .js-resolvable-timeline-thread-container, .inline-comments')
    ) {
      return;
    }
    if (el.id.startsWith('pullrequest-')) {
      return;
    }

    const bodyEl = el.querySelector('.comment-body, .js-comment-body');
    const body = (bodyEl?.textContent ?? '').trim();
    if (!body) return;

    const id = el.id || `conv-${idx}`;
    if (seen.has(id)) return;
    seen.add(id);

    const author = cleanText(el.querySelector('.author')?.textContent) || 'unknown';
    const timeEl = el.querySelector('relative-time, time');
    const timestamp =
      timeEl?.getAttribute('datetime') || cleanText(timeEl?.textContent) || undefined;
    const isReviewSummary = id.startsWith('pullrequestreview-');

    const item: ConversationComment = {
      id,
      author,
      body,
      timestamp,
    };
    if (isReviewSummary) item.isReviewSummary = true;
    comments.push(item);
  });

  return comments;
}

/**
 * Extracts the authenticated general PR comment form (`comment[body]`) from /pull/{id}.
 */
export function extractGeneralCommentForm(
  doc: Document,
  origin?: string
): FormActionData | undefined {
  const candidates = doc.querySelectorAll<HTMLFormElement>(
    'form.js-new-comment-form, form[action*="/comment"], form[action*="/issue_comments"]'
  );

  for (const form of candidates) {
    if (
      form.closest('.review-thread-component, .js-resolvable-timeline-thread-container, .inline-comments')
    ) {
      continue;
    }
    const action = form.getAttribute('action') ?? '';
    if (action.includes('review_comment')) continue;
    const data = extractFormData(form, origin);
    if (data && data.fields['authenticity_token']) {
      return data;
    }
  }
  return undefined;
}

/**
 * Extracts an authenticated inline review-comment creation form (and its per-form CSRF token)
 * from /pull/{id}/files (checking live forms and <template> blocks).
 */
export function extractInlineCommentForm(
  doc: Document,
  origin?: string
): FormActionData | undefined {
  const directForm = doc.querySelector<HTMLFormElement>(
    'form[action*="review_comment/create"], form[action*="review_comment"]'
  );
  const directData = extractFormData(directForm, origin);
  if (directData && directData.fields['authenticity_token']) {
    return directData;
  }

  const templates = doc.querySelectorAll<HTMLTemplateElement>('template');
  for (const tpl of templates) {
    const html = tpl.innerHTML;
    if (!html || !html.includes('review_comment')) continue;
    const fragDoc = new DOMParser().parseFromString(html, 'text/html');
    const form = fragDoc.querySelector<HTMLFormElement>('form[action*="review_comment"]');
    const data = extractFormData(form, origin);
    if (data && data.fields['authenticity_token']) {
      return data;
    }
  }

  return undefined;
}

/**
 * Checks if an HTTP response or HTML payload indicates a SAML SSO re-authentication gate.
 */
export function detectSsoGate(
  status: number,
  bodyText: string,
  ssoHeader?: string | null,
  contentType?: string | null
): boolean {
  if (ssoHeader && ssoHeader.toLowerCase().includes('required')) {
    return true;
  }
  if (status === 401 || status === 403) {
    return true;
  }
  if (contentType && !/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(contentType.trim())) {
    return false;
  }
  const trimmed = bodyText.trimStart();
  if (!/^<(?:!doctype\s+html|html|form)\b/i.test(trimmed)) return false;

  const hasSsoForm = /<form\b[^>]*\baction\s*=\s*["'][^"']*\/(?:sso|saml|sessions\/sso)(?:[/?#"'])/i.test(bodyText);
  const hasSsoTitle = /<title\b[^>]*>[^<]*single sign-on[^<]*<\/title>/i.test(bodyText);
  return hasSsoForm || (hasSsoTitle && /<form\b/i.test(bodyText));
}
