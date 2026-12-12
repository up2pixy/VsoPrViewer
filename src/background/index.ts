const CUSTOM_HOSTS_KEY = 'customGheHosts';
const DYNAMIC_SCRIPT_ID = 'vso-pr-viewer-ghe-content';

const ALLOWED_FETCH_PATH_REGEX =
  /^\/[^/]+\/[^/]+\/(?:raw\/|pull\/\d+(?:\.diff|\/files)?(?:$|\?))/;

interface SessionFetchResponse {
  ok: boolean;
  status: number;
  text: string;
  ssoHeader: string | null;
  contentType: string | null;
  finalUrl: string;
  durationMs: number;
  error?: string;
}

function isAllowedSessionFetchUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_FETCH_PATH_REGEX.test(parsed.pathname);
  } catch {
    return false;
  }
}

async function performSessionFetch(url: string): Promise<SessionFetchResponse> {
  if (!isAllowedSessionFetchUrl(url)) {
    return {
      ok: false,
      status: 0,
      text: '',
      ssoHeader: null,
      contentType: null,
      finalUrl: url,
      durationMs: 0,
      error: `Blocked disallowed fetch URL: ${url}`,
    };
  }

  const start = Date.now();
  try {
    const response = await fetch(url, {
      credentials: 'include',
      redirect: 'follow',
    });
    const text = await response.text();
    const durationMs = Date.now() - start;
    const ssoHeader = response.headers.get('X-GitHub-SSO');
    const contentType = response.headers.get('Content-Type');
    return {
      ok: response.ok,
      status: response.status,
      text,
      ssoHeader,
      contentType,
      finalUrl: response.url || url,
      durationMs,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      text: '',
      ssoHeader: null,
      contentType: null,
      finalUrl: url,
      durationMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function syncCustomHostScripts(): Promise<void> {
  const data = await chrome.storage.sync.get(CUSTOM_HOSTS_KEY);
  const hosts: string[] = Array.isArray(data[CUSTOM_HOSTS_KEY]) ? data[CUSTOM_HOSTS_KEY] : [];

  const existing = await chrome.scripting.getRegisteredContentScripts({
    ids: [DYNAMIC_SCRIPT_ID],
  });

  if (existing.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: [DYNAMIC_SCRIPT_ID] });
  }

  if (hosts.length > 0) {
    await chrome.scripting.registerContentScripts([
      {
        id: DYNAMIC_SCRIPT_ID,
        matches: hosts,
        js: ['content.js'],
        runAt: 'document_idle',
      },
    ]);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void syncCustomHostScripts();
});

chrome.runtime.onStartup.addListener(() => {
  void syncCustomHostScripts();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'SYNC_CUSTOM_HOSTS') {
    syncCustomHostScripts()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message?.type === 'SESSION_FETCH' && typeof message.url === 'string') {
    performSessionFetch(message.url).then((result) => sendResponse(result));
    return true;
  }

  return false;
});
