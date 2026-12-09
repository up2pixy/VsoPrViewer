import type { PrMetadata, PrState, ReviewComment, ReviewThread } from '../types/pr';

function cleanText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function parseStateText(raw: string): PrState {
  const lower = raw.toLowerCase();
  if (lower.includes('draft')) return 'draft';
  if (lower.includes('merged')) return 'merged';
  if (lower.includes('closed')) return 'closed';
  if (lower.includes('open')) return 'open';
  return 'unknown';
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

/**
 * Extracts review threads and their comments from a GitHub PR /files or conversation document.
 */
export function parseReviewThreadsFromDocument(doc: Document): ReviewThread[] {
  const threads: ReviewThread[] = [];
  const seenIds = new Set<string>();

  const threadContainers = doc.querySelectorAll<HTMLElement>(
    '.review-thread-component, [data-resolved], .js-resolvable-timeline-thread-container'
  );

  threadContainers.forEach((container, idx) => {
    const threadId =
      container.getAttribute('data-thread-id') ??
      container.id ??
      `thread-${idx}`;

    if (seenIds.has(threadId)) return;

    const isResolved =
      container.getAttribute('data-resolved') === 'true' ||
      container.classList.contains('is-resolved');

    // Locate associated file path from ancestor diff container or summary link
    const fileContainer = container.closest<HTMLElement>('[data-path], .file');
    const path =
      fileContainer?.getAttribute('data-path') ??
      cleanText(
        fileContainer?.querySelector('.file-info a[title]')?.getAttribute('title') ??
          container.querySelector('summary a')?.textContent
      ) ??
      'unknown';

    // Locate line number and side if present on surrounding diff row
    const lineHost = container.hasAttribute('data-line')
      ? container
      : container.closest<HTMLElement>('[data-line]');
    const lineAttr = lineHost?.getAttribute('data-line');
    const lineNum = lineAttr ? Number.parseInt(lineAttr, 10) : NaN;
    const line = Number.isFinite(lineNum) ? lineNum : null;

    const sideAttr =
      container.getAttribute('data-side') ??
      lineHost?.getAttribute('data-side') ??
      container.closest<HTMLElement>('[data-side]')?.getAttribute('data-side');
    const side: 'left' | 'right' | undefined =
      sideAttr === 'left' || sideAttr === 'deletion'
        ? 'left'
        : sideAttr === 'right' || sideAttr === 'addition'
          ? 'right'
          : undefined;

    const commentEls = container.querySelectorAll<HTMLElement>(
      '.review-comment, .js-comment'
    );

    const comments: ReviewComment[] = [];
    commentEls.forEach((commentEl, cIdx) => {
      const bodyEl = commentEl.querySelector('.comment-body, .js-comment-body');
      const body = (bodyEl?.textContent ?? '').trim();
      if (!body) return;

      const author =
        cleanText(commentEl.querySelector('.author')?.textContent) || 'unknown';
      const timeEl = commentEl.querySelector('relative-time, time');
      const timestamp = timeEl?.getAttribute('datetime') || cleanText(timeEl?.textContent) || undefined;

      comments.push({
        id: commentEl.id || `${threadId}-c${cIdx}`,
        author,
        body,
        timestamp,
      });
    });

    if (comments.length > 0) {
      seenIds.add(threadId);
      threads.push({
        id: threadId,
        path: path || 'unknown',
        line,
        side,
        isResolved,
        comments,
      });
    }
  });

  return threads;
}

/**
 * Checks if an HTTP response or HTML payload indicates a SAML SSO re-authentication gate.
 */
export function detectSsoGate(status: number, bodyText: string, ssoHeader?: string | null): boolean {
  if (ssoHeader && ssoHeader.toLowerCase().includes('required')) {
    return true;
  }
  if (status === 401 || status === 403) {
    return true;
  }
  if (/single sign-on/i.test(bodyText) && /saml/i.test(bodyText) && /<form/i.test(bodyText)) {
    return true;
  }
  return false;
}
