import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  clearFileDiffCache,
  createGeneralPrComment,
  createInlineComment,
  loadFileDiffContent,
  loadPrSnapshot,
  replyToReviewThread,
  SsoSessionError,
  toggleResolveThread,
} from '../adapter/githubSessionAdapter';
import type { DiffFile, FileDiffContent, PrContext, PrSnapshot, ReviewThread } from '../types/pr';
import { buildFileTree, flattenTreeFiles, getFilesUnderFolder } from './treeUtils';
import { FileTree, type TreeSelection } from './components/FileTree';
import {
  CodeMirrorDiffViewer,
  type DiffViewMode,
} from './components/CodeMirrorDiffViewer';
import { FolderDiffViewer } from './components/FolderDiffViewer';
import { OverviewCommentsTab } from './components/OverviewCommentsTab';
import {
  detectGitHubTheme,
  observeGitHubTheme,
  readThemePreference,
  resolveTheme,
  writeThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from './theme';

interface AppProps {
  context: PrContext;
  onClose: () => void;
}

const DEFAULT_SIDEBAR_WIDTH = 310;
const MIN_SIDEBAR_WIDTH = 210;
const MAX_SIDEBAR_WIDTH = 560;

function readViewedFromStorage(prUrl: string): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(`vso-pr-viewed:${prUrl}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x) => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeViewedToStorage(prUrl: string, viewed: Set<string>): void {
  try {
    window.sessionStorage.setItem(`vso-pr-viewed:${prUrl}`, JSON.stringify(Array.from(viewed)));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export const App: React.FC<AppProps> = ({ context, onClose }) => {
  const [snapshot, setSnapshot] = useState<PrSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ssoBanner, setSsoBanner] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<'files' | 'overview' | 'diagnostics'>('files');
  const [filterText, setFilterText] = useState('');
  const [selection, setSelection] = useState<TreeSelection | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [viewedFiles, setViewedFiles] = useState<Set<string>>(() =>
    readViewedFromStorage(context.url)
  );

  // Layout, theme & diff viewer preferences
  const [themePreference, setThemePreference] = useState<ThemePreference>(() =>
    readThemePreference()
  );
  const [githubTheme, setGithubTheme] = useState<ResolvedTheme>(() =>
    detectGitHubTheme(document)
  );
  const resolvedTheme = resolveTheme(themePreference, githubTheme);

  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [viewMode, setViewMode] = useState<DiffViewMode>('split');
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [collapseUnchanged, setCollapseUnchanged] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [showResolvedThreads, setShowResolvedThreads] = useState(true);

  // Lazy-loaded diff content for selected file
  const [fileContentState, setFileContentState] = useState<{
    loading: boolean;
    content: FileDiffContent | null;
    error: string | null;
  }>({ loading: false, content: null, error: null });

  const draggingRef = useRef(false);
  const loadedFilePathRef = useRef<string | null>(null);

  const loadData = async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    setSsoBanner(null);
    if (forceRefresh) {
      clearFileDiffCache(context.url);
    }
    try {
      const data = await loadPrSnapshot(context, document);
      setSnapshot(data);
      if (data.ssoRequired && data.ssoMessage) {
        setSsoBanner(data.ssoMessage);
      }
      if (data.files.length > 0) {
        setSelection((prev) => {
          if (prev?.kind === 'file' && data.files.some((f) => f.path === prev.path)) {
            return prev;
          }
          if (prev?.kind === 'folder') {
            return prev;
          }
          return { kind: 'folder', path: '' };
        });
      } else {
        setSelection(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    return observeGitHubTheme(setGithubTheme);
  }, []);

  const handleThemePreferenceChange = (next: ThemePreference) => {
    setThemePreference(next);
    writeThemePreference(next);
  };

  useEffect(() => {
    setViewedFiles(readViewedFromStorage(context.url));
    void loadData(false);
  }, [context.url]);

  const filteredFiles = useMemo(() => {
    if (!snapshot) return [];
    const query = filterText.trim().toLowerCase();
    if (!query) return snapshot.files;
    return snapshot.files.filter(
      (f) =>
        f.path.toLowerCase().includes(query) ||
        (f.oldPath && f.oldPath.toLowerCase().includes(query))
    );
  }, [snapshot, filterText]);

  const fileTree = useMemo(() => buildFileTree(filteredFiles), [filteredFiles]);
  const orderedFiles = useMemo(() => flattenTreeFiles(fileTree), [fileTree]);

  const selectedFile = useMemo(
    () =>
      selection?.kind === 'file'
        ? (snapshot?.files.find((f) => f.path === selection.path) ?? null)
        : null,
    [snapshot, selection]
  );

  const selectedFolderFiles = useMemo(() => {
    if (selection?.kind !== 'folder') return [];
    return getFilesUnderFolder(fileTree, selection.path);
  }, [fileTree, selection]);

  const selectedFileIndex = useMemo(() => {
    if (!selectedFile) return -1;
    return orderedFiles.findIndex((f) => f.path === selectedFile.path);
  }, [orderedFiles, selectedFile]);

  // Lazy-load full before/after blobs whenever the selected file changes
  useEffect(() => {
    if (!snapshot || !selectedFile || selectedFile.isGenerated || selectedFile.diffHiddenReason) {
      loadedFilePathRef.current = null;
      setFileContentState({ loading: false, content: null, error: null });
      return;
    }

    let cancelled = false;
    const isSameFile = loadedFilePathRef.current === selectedFile.path;
    if (!isSameFile) {
      setFileContentState({ loading: true, content: null, error: null });
    }

    loadFileDiffContent(context, snapshot.metadata, selectedFile)
      .then((content) => {
        if (!cancelled) {
          loadedFilePathRef.current = selectedFile.path;
          setFileContentState({ loading: false, content, error: null });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof SsoSessionError) {
          setSsoBanner(err.message);
        }
        setFileContentState({
          loading: false,
          content: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [context, snapshot, selectedFile]);

  const threadCountsByPath = useMemo(() => {
    const counts = new Map<string, { active: number; total: number }>();
    if (!snapshot) return counts;
    for (const thread of snapshot.threads) {
      const current = counts.get(thread.path) ?? { active: 0, total: 0 };
      current.total += 1;
      if (!thread.isResolved) current.active += 1;
      counts.set(thread.path, current);
    }
    return counts;
  }, [snapshot]);

  const selectedFileThreads = useMemo(() => {
    if (!snapshot || !selectedFile) return [];
    return snapshot.threads.filter((t) => t.path === selectedFile.path);
  }, [snapshot, selectedFile]);

  const toggleFolder = (folderPath: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const toggleViewed = (filePath: string) => {
    setViewedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      writeViewedToStorage(context.url, next);
      return next;
    });
  };

  const handleSplitterMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    draggingRef.current = true;
    const startX = e.clientX;
    const startWidth = sidebarWidth;

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!draggingRef.current) return;
      const nextWidth = Math.min(
        MAX_SIDEBAR_WIDTH,
        Math.max(MIN_SIDEBAR_WIDTH, startWidth + (moveEvent.clientX - startX))
      );
      setSidebarWidth(nextWidth);
    };

    const onMouseUp = () => {
      draggingRef.current = false;
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const totalAdditions = snapshot?.files.reduce((sum, f) => sum + f.additions, 0) ?? 0;
  const totalDeletions = snapshot?.files.reduce((sum, f) => sum + f.deletions, 0) ?? 0;
  const totalCommentItems =
    (snapshot?.threads.length ?? 0) + (snapshot?.conversationComments.length ?? 0);

  const handleCreateInlineComment = async (
    file: DiffFile,
    line: number,
    side: 'left' | 'right',
    body: string,
    startLine?: number
  ) => {
    if (!snapshot) return;
    try {
      await createInlineComment(snapshot, { file, line, startLine, side, body });
      await loadData(false);
    } catch (err) {
      if (err instanceof SsoSessionError) {
        setSsoBanner(err.message);
      }
      throw err;
    }
  };

  const handleReplyThread = async (thread: ReviewThread, body: string) => {
    try {
      await replyToReviewThread(thread, body);
      await loadData(false);
    } catch (err) {
      if (err instanceof SsoSessionError) {
        setSsoBanner(err.message);
      }
      throw err;
    }
  };

  const handleToggleResolve = async (thread: ReviewThread) => {
    try {
      await toggleResolveThread(thread);
      await loadData(false);
    } catch (err) {
      if (err instanceof SsoSessionError) {
        setSsoBanner(err.message);
      }
      throw err;
    }
  };

  const handleCreateGeneralComment = async (body: string) => {
    if (!snapshot) return;
    try {
      await createGeneralPrComment(snapshot, body);
      await loadData(false);
    } catch (err) {
      if (err instanceof SsoSessionError) {
        setSsoBanner(err.message);
      }
      throw err;
    }
  };

  return (
    <div
      className="ado-shell"
      data-theme={resolvedTheme}
      role="dialog"
      aria-label="Azure DevOps styled PR View"
    >
      <header className="ado-header">
        <div className="ado-header-left">
          <div className="ado-title-row">
            <span className="ado-pr-id">PR #{context.prNumber}</span>
            <h1 className="ado-title">
              {snapshot?.metadata.title ?? `Loading ${context.owner}/${context.repo}...`}
            </h1>
            {snapshot && (
              <span className={`ado-badge ado-badge-${snapshot.metadata.state}`}>
                {snapshot.metadata.state}
              </span>
            )}
          </div>
          <div className="ado-meta-row">
            <span>
              {context.owner}/{context.repo}
            </span>
            {snapshot && (
              <>
                <span>
                  by <strong>{snapshot.metadata.author}</strong>
                </span>
                <span className="ado-branch-pill">
                  {snapshot.metadata.headRef} → {snapshot.metadata.baseRef}
                </span>
                <span>
                  {snapshot.files.length} file(s){' '}
                  <span className="ado-stat-add">+{totalAdditions}</span>{' '}
                  <span className="ado-stat-del">-{totalDeletions}</span>
                </span>
              </>
            )}
          </div>
        </div>
        <div className="ado-header-actions">
          <select
            className="ado-select"
            aria-label="Color theme"
            title="Color theme (Auto follows GitHub's active theme)"
            value={themePreference}
            onChange={(e) => handleThemePreferenceChange(e.target.value as ThemePreference)}
          >
            <option value="auto">
              Theme: Auto ({githubTheme === 'dark' ? 'Dark' : 'Light'})
            </option>
            <option value="light">Theme: Light</option>
            <option value="dark">Theme: Dark</option>
          </select>
          <button
            type="button"
            className="ado-btn"
            onClick={() => void loadData(true)}
            disabled={loading}
          >
            {loading ? 'Loading...' : 'Refresh'}
          </button>
          <button type="button" className="ado-btn ado-btn-primary" onClick={onClose}>
            Back to GitHub
          </button>
        </div>
      </header>

      {ssoBanner && (
        <div className="ado-sso-banner">
          <span>
            <strong>SSO Session Refresh Needed:</strong> {ssoBanner}
          </span>
          <button
            type="button"
            className="ado-btn ado-btn-primary"
            onClick={() => window.location.reload()}
          >
            Reload for SSO
          </button>
        </div>
      )}

      <nav className="ado-tabs">
        {activeTab === 'files' && (
          <button
            type="button"
            className="ado-sidebar-toggle"
            onClick={() => setSidebarCollapsed((c) => !c)}
            title={sidebarCollapsed ? 'Show file tree' : 'Hide file tree'}
          >
            {sidebarCollapsed ? '☰ Show tree' : '☰ Files'}
          </button>
        )}
        <button
          type="button"
          className={`ado-tab ${activeTab === 'overview' ? 'ado-tab-active' : ''}`}
          onClick={() => setActiveTab('overview')}
        >
          Overview &amp; Comments ({totalCommentItems})
        </button>
        <button
          type="button"
          className={`ado-tab ${activeTab === 'files' ? 'ado-tab-active' : ''}`}
          onClick={() => setActiveTab('files')}
        >
          Files ({snapshot?.files.length ?? 0})
        </button>
        <button
          type="button"
          className={`ado-tab ${activeTab === 'diagnostics' ? 'ado-tab-active' : ''}`}
          onClick={() => setActiveTab('diagnostics')}
        >
          Session Diagnostics ({snapshot?.diagnostics.length ?? 0})
        </button>
      </nav>

      {error && (
        <div className="ado-empty">
          <strong>Error loading PR:</strong> {error}
        </div>
      )}

      {!error && loading && !snapshot && (
        <div className="ado-empty">Loading PR via active browser session...</div>
      )}

      {!error && snapshot && activeTab === 'overview' && (
        <OverviewCommentsTab
          snapshot={snapshot}
          onJumpToFile={(filePath) => {
            setSelection({ kind: 'file', path: filePath });
            setActiveTab('files');
          }}
          onReplyThread={handleReplyThread}
          onToggleResolve={handleToggleResolve}
          onCreateGeneralComment={handleCreateGeneralComment}
        />
      )}

      {!error && snapshot && activeTab === 'files' && (
        <div className="ado-body">
          {!sidebarCollapsed && (
            <>
              <aside className="ado-sidebar" style={{ width: `${sidebarWidth}px` }}>
                <FileTree
                  rootLabel={context.repo}
                  tree={fileTree}
                  totalFileCount={snapshot.files.length}
                  selection={selection}
                  filterText={filterText}
                  onFilterChange={setFilterText}
                  collapsedFolders={collapsedFolders}
                  onToggleFolder={toggleFolder}
                  onSetCollapsedFolders={setCollapsedFolders}
                  viewedFiles={viewedFiles}
                  onToggleViewed={toggleViewed}
                  threadCountsByPath={threadCountsByPath}
                  onSelectFile={(path) => setSelection({ kind: 'file', path })}
                  onSelectFolder={(path) => setSelection({ kind: 'folder', path })}
                />
              </aside>
              <div
                className="ado-splitter"
                role="separator"
                aria-orientation="vertical"
                title="Drag to resize file tree"
                onMouseDown={handleSplitterMouseDown}
              />
            </>
          )}

          <main className="ado-main">
            {selection?.kind === 'folder' ? (
              <FolderDiffViewer
                context={context}
                metadata={snapshot.metadata}
                folderPath={selection.path}
                rootLabel={context.repo}
                files={selectedFolderFiles}
                allThreads={snapshot.threads}
                theme={resolvedTheme}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                splitRatio={splitRatio}
                onSplitRatioChange={setSplitRatio}
                wordWrap={wordWrap}
                onWordWrapChange={setWordWrap}
                showResolvedThreads={showResolvedThreads}
                onShowResolvedThreadsChange={setShowResolvedThreads}
                viewedFiles={viewedFiles}
                onToggleViewed={toggleViewed}
                onOpenSingleFile={(path) => setSelection({ kind: 'file', path })}
                onSsoError={setSsoBanner}
                onCreateComment={handleCreateInlineComment}
                onReplyThread={handleReplyThread}
                onToggleResolve={handleToggleResolve}
              />
            ) : !selectedFile ? (
              <div className="ado-empty">Select a file or folder from the tree to inspect diffs.</div>
            ) : (
              <CodeMirrorDiffViewer
                file={selectedFile}
                baseLabel={
                  snapshot.metadata.baseSha
                    ? `${snapshot.metadata.baseRef} (${snapshot.metadata.baseSha.slice(0, 7)})`
                    : snapshot.metadata.baseRef
                }
                headLabel={
                  snapshot.metadata.headSha
                    ? `${snapshot.metadata.headRef} (${snapshot.metadata.headSha.slice(0, 7)})`
                    : snapshot.metadata.headRef
                }
                content={fileContentState.content}
                loading={fileContentState.loading}
                error={fileContentState.error}
                threads={selectedFileThreads}
                theme={resolvedTheme}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                splitRatio={splitRatio}
                onSplitRatioChange={setSplitRatio}
                collapseUnchanged={collapseUnchanged}
                onCollapseUnchangedChange={setCollapseUnchanged}
                wordWrap={wordWrap}
                onWordWrapChange={setWordWrap}
                showResolvedThreads={showResolvedThreads}
                onShowResolvedThreadsChange={setShowResolvedThreads}
                isViewed={viewedFiles.has(selectedFile.path)}
                onToggleViewed={() => toggleViewed(selectedFile.path)}
                hasPrevFile={selectedFileIndex > 0}
                hasNextFile={
                  selectedFileIndex >= 0 && selectedFileIndex < orderedFiles.length - 1
                }
                onPrevFile={() => {
                  if (selectedFileIndex > 0) {
                    setSelection({ kind: 'file', path: orderedFiles[selectedFileIndex - 1].path });
                  }
                }}
                onNextFile={() => {
                  if (selectedFileIndex >= 0 && selectedFileIndex < orderedFiles.length - 1) {
                    setSelection({ kind: 'file', path: orderedFiles[selectedFileIndex + 1].path });
                  }
                }}
                onCreateComment={handleCreateInlineComment}
                onReplyThread={handleReplyThread}
                onToggleResolve={handleToggleResolve}
              />
            )}
          </main>
        </div>
      )}

      {!error && snapshot && activeTab === 'diagnostics' && (
        <div className="ado-diagnostics">
          <div className="ado-diag-card">
            <h3>Browser Session Diagnostics</h3>
            <p>
              Origin: <code>{context.origin}</code> · Loaded at{' '}
              <code>{snapshot.loadedAt}</code> · CSRF token detected:{' '}
              <strong>{snapshot.metadata.csrfToken ? 'Yes' : 'No'}</strong> · Base SHA:{' '}
              <code>{snapshot.metadata.baseSha?.slice(0, 7) ?? 'n/a'}</code> · Head SHA:{' '}
              <code>{snapshot.metadata.headSha?.slice(0, 7) ?? 'n/a'}</code>
            </p>
            {snapshot.diagnostics.map((item, idx) => (
              <div key={idx} className="ado-diag-row">
                <div>
                  <strong>{item.name}</strong>
                  <div>{item.detail}</div>
                </div>
                <div className={`ado-diag-${item.status}`}>
                  {item.status.toUpperCase()}
                  {item.durationMs !== undefined ? ` (${item.durationMs}ms)` : ''}
                </div>
              </div>
            ))}
          </div>

          <div className="ado-diag-card">
            <h4>Extracted Review Threads ({snapshot.threads.length})</h4>
            {snapshot.threads.length === 0 ? (
              <p>No review threads detected yet on this PR.</p>
            ) : (
              snapshot.threads.map((t) => (
                <div key={t.id} className="ado-diag-row">
                  <span>
                    <code>{t.path}</code>
                    {t.line ? `:${t.line}` : ''} ({t.comments.length} comment(s))
                  </span>
                  <span>{t.isResolved ? 'Resolved' : 'Active'}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
