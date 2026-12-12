import type {
  ConversationComment,
  DiagnosticCheck,
  DiffFile,
  FileDiffContent,
  FormActionData,
  PrContext,
  PrMetadata,
  PrSnapshot,
  RawFileResult,
  ReviewThread,
} from '../types/pr';
import { computeDiffPosition, parseUnifiedDiff, reconstructDiffSides } from './diffParser';
import {
  detectSsoGate,
  extractGeneralCommentForm,
  extractInlineCommentForm,
  mergeReviewThreads,
  parseConversationCommentsFromDocument,
  parseGeneratedFilePathsFromDocument,
  parseHiddenFileDiffReasonsFromDocument,
  parsePrMetadataFromDocument,
  parseReviewThreadsFromDocument,
} from './htmlParser';

export class SsoSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsoSessionError';
  }
}

interface SessionFetchResult {
  text: string;
  status: number;
  durationMs: number;
  ssoHeader: string | null;
  contentType: string | null;
  finalUrl: string;
}

/**
 * Fetches a GitHub/GHE URL using active browser session cookies.
 * Routes through the MV3 background service worker when available so cross-origin 302 redirects
 * (e.g. /raw/ -> raw.githubusercontent.com or raw.*.ghe.com, .diff -> patch-diff.githubusercontent.com)
 * are not blocked by page CORS.
 */
async function fetchWithSession(url: string): Promise<SessionFetchResult> {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    const response = (await chrome.runtime.sendMessage({
      type: 'SESSION_FETCH',
      url,
    })) as
      | {
          ok: boolean;
          status: number;
          text: string;
          ssoHeader: string | null;
          contentType?: string | null;
          finalUrl: string;
          durationMs: number;
          error?: string;
        }
      | undefined;

    if (!response) {
      throw new Error(`No response from extension background worker for ${url}`);
    }
    if (response.error) {
      throw new Error(`${response.error} (${url})`);
    }
    return {
      text: response.text,
      status: response.status,
      durationMs: response.durationMs,
      ssoHeader: response.ssoHeader,
      contentType: response.contentType ?? null,
      finalUrl: response.finalUrl,
    };
  }

  const start = performance.now();
  const response = await fetch(url, {
    credentials: 'include',
    redirect: 'follow',
  });
  const text = await response.text();
  const durationMs = Math.round(performance.now() - start);
  const ssoHeader = response.headers.get('X-GitHub-SSO');
  const contentType = response.headers.get('Content-Type');
  return { text, status: response.status, durationMs, ssoHeader, contentType, finalUrl: response.url || url };
}

function encodePathSegments(value: string): string {
  return value
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function fetchSameOriginHtml(url: string): Promise<SessionFetchResult> {
  const start = performance.now();
  const response = await fetch(url, {
    credentials: 'include',
    redirect: 'follow',
    headers: {
      Accept: 'text/html,application/xhtml+xml',
    },
  });
  const text = await response.text();
  const durationMs = Math.round(performance.now() - start);
  const ssoHeader = response.headers.get('X-GitHub-SSO');
  return {
    text,
    status: response.status,
    durationMs,
    ssoHeader,
    contentType: response.headers.get('Content-Type'),
    finalUrl: response.url || url,
  };
}

/**
 * Loads a complete PR snapshot using only the user's active browser session cookies.
 * Fetches .diff (via background worker to bypass cross-origin redirect CORS), plus same-origin
 * /files and /pull/{id} HTML to extract all review threads, conversation comments, and per-form
 * CSRF tokens.
 */
export async function loadPrSnapshot(
  context: PrContext,
  currentDocument?: Document
): Promise<PrSnapshot> {
  const diagnostics: DiagnosticCheck[] = [];
  let ssoRequired = false;
  let ssoMessage: string | undefined;

  let metadata: PrMetadata = currentDocument
    ? parsePrMetadataFromDocument(currentDocument, 'dom')
    : {
        title: `PR #${context.prNumber}`,
        state: 'unknown',
        author: 'unknown',
        baseRef: 'main',
        headRef: 'head',
        descriptionText: '',
        source: 'dom',
      };

  diagnostics.push({
    name: 'DOM Metadata',
    status: metadata.title ? 'ok' : 'warning',
    detail: `Title: "${metadata.title}" (${metadata.headRef} -> ${metadata.baseRef})${metadata.headSha ? `, headSha: ${metadata.headSha.slice(0, 7)}` : ''}`,
  });

  const domThreads = currentDocument
    ? parseReviewThreadsFromDocument(currentDocument, context.origin)
    : [];
  let conversationComments: ConversationComment[] = currentDocument
    ? parseConversationCommentsFromDocument(currentDocument)
    : [];
  let generalCommentForm: FormActionData | undefined = currentDocument
    ? extractGeneralCommentForm(currentDocument, context.origin)
    : undefined;
  let inlineCommentForm: FormActionData | undefined = currentDocument
    ? extractInlineCommentForm(currentDocument, context.origin)
    : undefined;

  const currentPath =
    typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') : '';
  const prBasePath = `/${context.owner}/${context.repo}/pull/${context.prNumber}`;
  const isOnFilesTab = currentPath === `${prBasePath}/files` || currentPath === `${prBasePath}/changes`;
  const isOnConversationTab = currentPath === prBasePath;

  const diffUrl = `${context.url}.diff`;
  const filesPageUrl = `${context.url}/files`;
  const conversationUrl = context.url;

  // Run .diff, /files HTML, and /pull/{id} Conversation HTML fetches in parallel
  const [diffSettled, filesSettled, convSettled] = await Promise.allSettled([
    fetchWithSession(diffUrl),
    isOnFilesTab && inlineCommentForm && metadata.headSha
      ? Promise.resolve(null)
      : fetchSameOriginHtml(filesPageUrl),
    isOnConversationTab && generalCommentForm
      ? Promise.resolve(null)
      : fetchSameOriginHtml(conversationUrl),
  ]);

  let files: DiffFile[] = [];
  if (diffSettled.status === 'fulfilled') {
    const res = diffSettled.value;
    if (detectSsoGate(res.status, res.text, res.ssoHeader, res.contentType)) {
      ssoRequired = true;
      ssoMessage = `SAML SSO re-authentication required (HTTP ${res.status} on ${diffUrl}).`;
      diagnostics.push({
        name: 'Session Diff (.diff)',
        status: 'error',
        detail: ssoMessage,
        durationMs: res.durationMs,
      });
    } else if (res.status >= 200 && res.status < 300) {
      files = parseUnifiedDiff(res.text);
      diagnostics.push({
        name: 'Session Diff (.diff)',
        status: 'ok',
        detail: `Loaded ${files.length} changed file(s) (${res.text.length.toLocaleString()} bytes)`,
        durationMs: res.durationMs,
      });
    } else {
      diagnostics.push({
        name: 'Session Diff (.diff)',
        status: 'error',
        detail: `HTTP ${res.status} fetching ${diffUrl}`,
        durationMs: res.durationMs,
      });
    }
  } else {
    diagnostics.push({
      name: 'Session Diff (.diff)',
      status: 'error',
      detail:
        diffSettled.reason instanceof Error
          ? diffSettled.reason.message
          : String(diffSettled.reason),
    });
  }

  let filesThreads: ReviewThread[] = [];
  const generatedPaths = currentDocument
    ? parseGeneratedFilePathsFromDocument(currentDocument)
    : new Set<string>();
  const hiddenDiffReasons = currentDocument
    ? parseHiddenFileDiffReasonsFromDocument(currentDocument)
    : new Map<string, string>();
  if (filesSettled.status === 'fulfilled' && filesSettled.value) {
    const res = filesSettled.value;
    if (detectSsoGate(res.status, res.text, res.ssoHeader, res.contentType)) {
      ssoRequired = true;
      ssoMessage = `SAML SSO re-authentication required (HTTP ${res.status} on ${filesPageUrl}).`;
      diagnostics.push({
        name: 'Files Page HTML (/files)',
        status: 'error',
        detail: ssoMessage,
        durationMs: res.durationMs,
      });
    } else if (res.status >= 200 && res.status < 300) {
      const parsedDoc = new DOMParser().parseFromString(res.text, 'text/html');
      for (const path of parseGeneratedFilePathsFromDocument(parsedDoc)) {
        generatedPaths.add(path);
      }
      for (const [path, reason] of parseHiddenFileDiffReasonsFromDocument(parsedDoc)) {
        hiddenDiffReasons.set(path, reason);
      }
      const filesMeta = parsePrMetadataFromDocument(parsedDoc, 'fetched-html');
      if (!metadata.headSha && filesMeta.headSha) {
        metadata = {
          ...metadata,
          headSha: filesMeta.headSha,
          baseSha: metadata.baseSha ?? filesMeta.baseSha,
        };
      }
      if (!metadata.csrfToken && filesMeta.csrfToken) {
        metadata = { ...metadata, csrfToken: filesMeta.csrfToken };
      }
      filesThreads = parseReviewThreadsFromDocument(parsedDoc, context.origin);
      inlineCommentForm =
        inlineCommentForm ?? extractInlineCommentForm(parsedDoc, context.origin);
      diagnostics.push({
        name: 'Files Page HTML (/files)',
        status: 'ok',
        detail: `Parsed ${filesThreads.length} inline thread(s)${metadata.headSha ? `, headSha: ${metadata.headSha.slice(0, 7)}` : ''}`,
        durationMs: res.durationMs,
      });
    } else {
      diagnostics.push({
        name: 'Files Page HTML (/files)',
        status: 'warning',
        detail: `HTTP ${res.status} fetching ${filesPageUrl}`,
        durationMs: res.durationMs,
      });
    }
  } else if (filesSettled.status === 'rejected') {
    diagnostics.push({
      name: 'Files Page HTML (/files)',
      status: 'warning',
      detail:
        filesSettled.reason instanceof Error
          ? filesSettled.reason.message
          : String(filesSettled.reason),
    });
  }

  let convThreads: ReviewThread[] = [];
  if (convSettled.status === 'fulfilled' && convSettled.value) {
    const res = convSettled.value;
    if (detectSsoGate(res.status, res.text, res.ssoHeader, res.contentType)) {
      ssoRequired = true;
      ssoMessage = `SAML SSO re-authentication required (HTTP ${res.status} on ${conversationUrl}).`;
      diagnostics.push({
        name: 'Conversation HTML',
        status: 'error',
        detail: ssoMessage,
        durationMs: res.durationMs,
      });
    } else if (res.status >= 200 && res.status < 300) {
      const parsedDoc = new DOMParser().parseFromString(res.text, 'text/html');
      const convMeta = parsePrMetadataFromDocument(parsedDoc, 'fetched-html');
      if (!metadata.descriptionText && convMeta.descriptionText) {
        metadata = { ...metadata, descriptionText: convMeta.descriptionText };
      }
      if (!metadata.baseSha && convMeta.baseSha) {
        metadata = { ...metadata, baseSha: convMeta.baseSha };
      }
      if (!metadata.headSha && convMeta.headSha) {
        metadata = { ...metadata, headSha: convMeta.headSha };
      }
      convThreads = parseReviewThreadsFromDocument(parsedDoc, context.origin);
      const parsedConvComments = parseConversationCommentsFromDocument(parsedDoc);
      if (parsedConvComments.length > conversationComments.length) {
        conversationComments = parsedConvComments;
      }
      generalCommentForm =
        generalCommentForm ?? extractGeneralCommentForm(parsedDoc, context.origin);
      diagnostics.push({
        name: 'Conversation HTML',
        status: 'ok',
        detail: `Parsed ${conversationComments.length} general comment(s), ${convThreads.length} timeline thread(s)`,
        durationMs: res.durationMs,
      });
    }
  } else if (convSettled.status === 'rejected') {
    diagnostics.push({
      name: 'Conversation HTML',
      status: 'warning',
      detail:
        convSettled.reason instanceof Error
          ? convSettled.reason.message
          : String(convSettled.reason),
    });
  }

  const threads = mergeReviewThreads([filesThreads, domThreads, convThreads]);
  files = files.map((file) => {
    const isGenerated = generatedPaths.has(file.path);
    const diffHiddenReason = hiddenDiffReasons.get(file.path);
    if (!isGenerated && !diffHiddenReason) return file;
    return {
      ...file,
      ...(isGenerated ? { isGenerated: true } : {}),
      ...(diffHiddenReason ? { diffHiddenReason } : {}),
      hunks: [],
    };
  });

  return {
    context,
    metadata,
    files,
    threads,
    conversationComments,
    generalCommentForm,
    inlineCommentForm,
    ssoRequired,
    ssoMessage,
    diagnostics,
    loadedAt: new Date().toISOString(),
  };
}

async function submitSameOriginForm(
  actionUrl: string,
  fields: Record<string, string>
): Promise<{ status: number; text: string }> {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    formData.append(key, value);
  }

  const response = await fetch(actionUrl, {
    method: 'POST',
    credentials: 'include',
    redirect: 'follow',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/html, */*',
    },
    body: formData,
  });

  const text = await response.text();
  const ssoHeader = response.headers.get('X-GitHub-SSO');
  if (detectSsoGate(response.status, text, ssoHeader, response.headers.get('Content-Type'))) {
    throw new SsoSessionError(`SAML SSO re-authentication required (HTTP ${response.status}).`);
  }

  if (response.status < 200 || response.status >= 300) {
    let reason = `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(text) as { message?: string; errors?: string[] };
      if (parsed.message) reason = `${reason}: ${parsed.message}`;
      else if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        reason = `${reason}: ${parsed.errors.join(', ')}`;
      }
    } catch {
      const compact = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (compact) reason = `${reason}: ${compact.slice(0, 140)}`;
    }
    throw new Error(reason);
  }

  return { status: response.status, text };
}

/**
 * Dynamically fetches GitHub's inline review-comment creation form fragment for a specific line
 * so we get a fresh per-form CSRF token and exact hidden fields.
 */
async function fetchInlineCommentFormForLine(
  context: PrContext,
  metadata: PrMetadata,
  path: string,
  line: number,
  side: 'left' | 'right',
  position: number | null,
  startLine?: number | null
): Promise<FormActionData | undefined> {
  const params = new URLSearchParams({
    path,
    line: String(line),
    side,
  });
  if (startLine !== null && startLine !== undefined && startLine < line) {
    params.set('start_line', String(startLine));
    params.set('start_side', side);
  }
  if (position !== null) params.set('position', String(position));
  if (metadata.baseSha) params.set('comparison_start_oid', metadata.baseSha);
  if (metadata.headSha) params.set('comparison_end_oid', metadata.headSha);

  const formUrls = [
    `${context.url}/review_comment/form?${params.toString()}`,
    `${context.url}/review_comment/new?${params.toString()}`,
  ];

  for (const url of formUrls) {
    try {
      const res = await fetch(url, {
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'text/html' },
      });
      if (!res.ok) continue;
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const extracted = extractInlineCommentForm(doc, context.origin);
      if (extracted) return extracted;
    } catch {
      // Try next fallback
    }
  }
  return undefined;
}

export interface CreateInlineCommentInput {
  file: DiffFile;
  line: number;
  startLine?: number;
  side: 'left' | 'right';
  body: string;
}

/**
 * Posts a new single-line or multi-line inline diff comment using only the active browser
 * session + per-form CSRF token.
 */
export async function createInlineComment(
  snapshot: PrSnapshot,
  input: CreateInlineCommentInput
): Promise<void> {
  const body = input.body.trim();
  if (!body) {
    throw new Error('Comment cannot be empty.');
  }

  const endLine =
    input.startLine !== undefined ? Math.max(input.startLine, input.line) : input.line;
  const startLine =
    input.startLine !== undefined && input.startLine !== input.line
      ? Math.min(input.startLine, input.line)
      : null;

  const position = computeDiffPosition(input.file, endLine, input.side);

  // 1. Try fetching the live form fragment for this exact line/range (freshest per-form CSRF token)
  let form = await fetchInlineCommentFormForLine(
    snapshot.context,
    snapshot.metadata,
    input.file.path,
    endLine,
    input.side,
    position,
    startLine
  );

  // 2. Fall back to pre-extracted inline form template from /files
  if (!form && snapshot.inlineCommentForm) {
    form = {
      action: snapshot.inlineCommentForm.action,
      method: snapshot.inlineCommentForm.method,
      fields: { ...snapshot.inlineCommentForm.fields },
    };
  }

  // 3. Fall back to an existing thread's review_comment/create form (strip reply-specific fields)
  if (!form) {
    const templateThread = snapshot.threads.find(
      (t) => t.replyForm && t.replyForm.action.includes('review_comment')
    );
    if (templateThread?.replyForm) {
      const cloned = { ...templateThread.replyForm.fields };
      delete cloned['in_reply_to'];
      delete cloned['pull_request_review_id'];
      form = {
        action: templateThread.replyForm.action,
        method: templateThread.replyForm.method,
        fields: cloned,
      };
    }
  }

  if (!form || !form.fields['authenticity_token']) {
    throw new Error(
      'Could not locate GitHub inline comment CSRF form on this PR. Open the GitHub Files Changed tab once or verify you have comment permissions.'
    );
  }

  const fields: Record<string, string> = {
    ...form.fields,
    path: input.file.path,
    line: String(endLine),
    side: input.side,
    start_line: startLine !== null ? String(startLine) : '',
    start_side: startLine !== null ? input.side : '',
    'comment[body]': body,
    single_comment: '1',
  };
  if (position !== null) {
    fields['position'] = String(position);
  }
  if (snapshot.metadata.baseSha && !fields['comparison_start_oid']) {
    fields['comparison_start_oid'] = snapshot.metadata.baseSha;
  }
  if (snapshot.metadata.headSha && !fields['comparison_end_oid']) {
    fields['comparison_end_oid'] = snapshot.metadata.headSha;
  }

  await submitSameOriginForm(form.action, fields);
}

/**
 * Replies to an existing inline review thread using the thread's extracted reply form & CSRF token.
 */
export async function replyToReviewThread(
  thread: ReviewThread,
  bodyText: string
): Promise<void> {
  const body = bodyText.trim();
  if (!body) {
    throw new Error('Reply cannot be empty.');
  }
  if (!thread.replyForm || !thread.replyForm.fields['authenticity_token']) {
    throw new Error(
      'Reply form token unavailable for this thread. Click Refresh to reload thread tokens.'
    );
  }

  const fields: Record<string, string> = {
    ...thread.replyForm.fields,
    'comment[body]': body,
  };
  if (!('single_comment' in fields)) {
    fields['single_comment'] = '1';
  }

  await submitSameOriginForm(thread.replyForm.action, fields);
}

/**
 * Resolves or reopens an existing review thread using its extracted resolve/unresolve form.
 */
export async function toggleResolveThread(thread: ReviewThread): Promise<void> {
  if (!thread.resolveForm || !thread.resolveForm.fields['authenticity_token']) {
    throw new Error(
      'Resolve/reopen form token unavailable for this thread. Click Refresh to reload.'
    );
  }

  await submitSameOriginForm(thread.resolveForm.action, thread.resolveForm.fields);
}

/**
 * Posts a general PR conversation comment using the /pull/{id} comment form & CSRF token.
 */
export async function createGeneralPrComment(
  snapshot: PrSnapshot,
  bodyText: string
): Promise<void> {
  const body = bodyText.trim();
  if (!body) {
    throw new Error('Comment cannot be empty.');
  }
  if (!snapshot.generalCommentForm || !snapshot.generalCommentForm.fields['authenticity_token']) {
    throw new Error(
      'General comment CSRF form unavailable on this PR. Check that you are signed in and the PR is not locked.'
    );
  }

  const fields: Record<string, string> = {
    ...snapshot.generalCommentForm.fields,
    'comment[body]': body,
  };

  await submitSameOriginForm(snapshot.generalCommentForm.action, fields);
}

/**
 * Fetches the full raw contents of a file at a specific git ref/SHA using browser session cookies.
 * Works on private repos and GitHub Enterprise without a PAT.
 */
export async function fetchRawFile(
  context: PrContext,
  ref: string,
  filePath: string
): Promise<RawFileResult> {
  const encodedRef = encodePathSegments(ref);
  const encodedPath = encodePathSegments(filePath);
  const url = `${context.origin}/${context.owner}/${context.repo}/raw/${encodedRef}/${encodedPath}`;

  const res = await fetchWithSession(url);
  if (detectSsoGate(res.status, res.text, res.ssoHeader, res.contentType)) {
    throw new SsoSessionError(`SAML SSO required to read raw file (${res.status})`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }

  return {
    content: res.text,
    url: res.finalUrl || url,
    bytes: res.text.length,
    durationMs: res.durationMs,
  };
}

const fileDiffCache = new Map<string, FileDiffContent>();

export function clearFileDiffCache(prUrl?: string): void {
  if (!prUrl) {
    fileDiffCache.clear();
    return;
  }
  const prefix = `${prUrl}::`;
  for (const key of fileDiffCache.keys()) {
    if (key.startsWith(prefix)) {
      fileDiffCache.delete(key);
    }
  }
}

/**
 * Lazy-loads the before/after full file contents for a changed PR file using active browser
 * session cookies, with in-memory caching and automatic fallback to reconstructed diff hunks.
 */
export async function loadFileDiffContent(
  context: PrContext,
  metadata: PrMetadata,
  file: DiffFile
): Promise<FileDiffContent> {
  if (file.isGenerated || file.diffHiddenReason) {
    throw new Error(file.diffHiddenReason ?? 'Generated file: diff hidden by default on GitHub.');
  }
  const cacheKey = `${context.url}::${file.oldPath ?? ''}->${file.path}::${metadata.baseSha ?? metadata.baseRef}::${metadata.headSha ?? metadata.headRef}`;
  const cached = fileDiffCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  if (file.isBinary) {
    const empty: FileDiffContent = {
      original: '',
      modified: '',
      source: 'diff-hunks',
    };
    fileDiffCache.set(cacheKey, empty);
    return empty;
  }

  const baseRef = metadata.baseSha || metadata.baseRef;
  const headRef = metadata.headSha || metadata.headRef;
  const originalPath = file.oldPath ?? file.path;

  const needsOriginal = file.status !== 'added';
  const needsModified = file.status !== 'deleted';

  try {
    const [originalRes, modifiedRes] = await Promise.all([
      needsOriginal ? fetchRawFile(context, baseRef, originalPath) : Promise.resolve(null),
      needsModified ? fetchRawFile(context, headRef, file.path) : Promise.resolve(null),
    ]);

    const result: FileDiffContent = {
      original: originalRes?.content ?? '',
      modified: modifiedRes?.content ?? '',
      source: 'raw-blobs',
    };
    fileDiffCache.set(cacheKey, result);
    return result;
  } catch (err) {
    if (err instanceof SsoSessionError) {
      throw err;
    }

    const reconstructed = reconstructDiffSides(file);
    const fallback: FileDiffContent = {
      original: reconstructed.original,
      modified: reconstructed.modified,
      source: 'diff-hunks',
      warning: `Showing diff hunks only (raw blob fetch failed: ${err instanceof Error ? err.message : String(err)})`,
    };
    fileDiffCache.set(cacheKey, fallback);
    return fallback;
  }
}
