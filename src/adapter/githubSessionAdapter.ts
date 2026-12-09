import type {
  DiagnosticCheck,
  DiffFile,
  FileDiffContent,
  PrContext,
  PrMetadata,
  PrSnapshot,
  RawFileResult,
  ReviewThread,
} from '../types/pr';
import { parseUnifiedDiff, reconstructDiffSides } from './diffParser';
import {
  detectSsoGate,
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
  return { text, status: response.status, durationMs, ssoHeader, finalUrl: response.url || url };
}

function encodePathSegments(value: string): string {
  return value
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Loads a complete Phase 1 PR snapshot using only the user's active browser session cookies.
 * Zero PAT or OAuth tokens required.
 */
export async function loadPrSnapshot(
  context: PrContext,
  currentDocument?: Document
): Promise<PrSnapshot> {
  const diagnostics: DiagnosticCheck[] = [];
  let ssoRequired = false;
  let ssoMessage: string | undefined;

  // 1. Metadata from current DOM (if available)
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

  // 2. Fetch PR unified diff (.diff) via active browser session
  let files: DiffFile[] = [];
  const diffUrl = `${context.url}.diff`;
  try {
    const res = await fetchWithSession(diffUrl);
    if (detectSsoGate(res.status, res.text, res.ssoHeader)) {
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
  } catch (err) {
    diagnostics.push({
      name: 'Session Diff (.diff)',
      status: 'error',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Extract review threads (try current DOM first, then fetch /files if needed or if headSha missing)
  let threads: ReviewThread[] = currentDocument
    ? parseReviewThreadsFromDocument(currentDocument)
    : [];

  const needsFilesPageFetch = !metadata.headSha || threads.length === 0;
  if (needsFilesPageFetch && !ssoRequired) {
    const filesPageUrl = `${context.url}/files`;
    try {
      const res = await fetchWithSession(filesPageUrl);
      if (detectSsoGate(res.status, res.text, res.ssoHeader)) {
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
        const filesMeta = parsePrMetadataFromDocument(parsedDoc, 'fetched-html');
        if (!metadata.headSha && filesMeta.headSha) {
          metadata = { ...metadata, headSha: filesMeta.headSha, baseSha: metadata.baseSha ?? filesMeta.baseSha };
        }
        if (!metadata.csrfToken && filesMeta.csrfToken) {
          metadata = { ...metadata, csrfToken: filesMeta.csrfToken };
        }
        const fetchedThreads = parseReviewThreadsFromDocument(parsedDoc);
        if (fetchedThreads.length > threads.length) {
          threads = fetchedThreads;
        }
        diagnostics.push({
          name: 'Files Page HTML (/files)',
          status: 'ok',
          detail: `Parsed ${threads.length} thread(s)${metadata.headSha ? `, headSha: ${metadata.headSha.slice(0, 7)}` : ', headSha not found'}`,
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
    } catch (err) {
      diagnostics.push({
        name: 'Files Page HTML (/files)',
        status: 'warning',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    diagnostics.push({
      name: 'Review Threads (DOM)',
      status: 'ok',
      detail: `Parsed ${threads.length} thread(s) from current DOM`,
    });
  }

  return {
    context,
    metadata,
    files,
    threads,
    ssoRequired,
    ssoMessage,
    diagnostics,
    loadedAt: new Date().toISOString(),
  };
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
  if (detectSsoGate(res.status, res.text, res.ssoHeader)) {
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
