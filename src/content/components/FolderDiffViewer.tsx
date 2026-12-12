import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, highlightSpecialChars, lineNumbers } from '@codemirror/view';
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import {
  loadFileDiffContent,
  SsoSessionError,
} from '../../adapter/githubSessionAdapter';
import type {
  DiffFile,
  FileDiffContent,
  PrContext,
  PrMetadata,
  ReviewThread,
} from '../../types/pr';
import type { ResolvedTheme } from '../theme';
import { createAdoDiffThemeExtensions } from '../codemirror/adoTheme';
import { getLanguageExtension } from '../codemirror/languages';
import {
  createCommentGutterAndComposerExtension,
  createInlineThreadsExtension,
  type InlineCommentCallbacks,
} from '../codemirror/threadWidgets';
import type { DiffViewMode } from './CodeMirrorDiffViewer';

interface FolderDiffViewerProps {
  context: PrContext;
  metadata: PrMetadata;
  folderPath: string;
  rootLabel: string;
  files: DiffFile[];
  allThreads: ReviewThread[];
  theme: ResolvedTheme;
  viewMode: DiffViewMode;
  onViewModeChange: (mode: DiffViewMode) => void;
  splitRatio: number;
  onSplitRatioChange: (ratio: number) => void;
  wordWrap: boolean;
  onWordWrapChange: (value: boolean) => void;
  showResolvedThreads: boolean;
  onShowResolvedThreadsChange: (value: boolean) => void;
  viewedFiles: Set<string>;
  onToggleViewed: (filePath: string) => void;
  onOpenSingleFile: (filePath: string) => void;
  onSsoError: (message: string) => void;
  onCreateComment: (
    file: DiffFile,
    line: number,
    side: 'left' | 'right',
    body: string,
    startLine?: number
  ) => Promise<void>;
  onReplyThread: (thread: ReviewThread, body: string) => Promise<void>;
  onToggleResolve: (thread: ReviewThread) => Promise<void>;
}

interface FolderFileDiffCardProps {
  context: PrContext;
  metadata: PrMetadata;
  file: DiffFile;
  threads: ReviewThread[];
  theme: ResolvedTheme;
  viewMode: DiffViewMode;
  splitRatio: number;
  onSplitRatioChange: (ratio: number) => void;
  collapseUnchanged: boolean;
  wordWrap: boolean;
  showResolvedThreads: boolean;
  isViewed: boolean;
  isCollapsedCard: boolean;
  eagerLoad: boolean;
  scrollRoot: HTMLElement | null;
  onToggleCard: () => void;
  onToggleViewed: () => void;
  onOpenSingleFile: () => void;
  onSsoError: (message: string) => void;
  onCreateComment: (
    file: DiffFile,
    line: number,
    side: 'left' | 'right',
    body: string,
    startLine?: number
  ) => Promise<void>;
  onReplyThread: (thread: ReviewThread, body: string) => Promise<void>;
  onToggleResolve: (thread: ReviewThread) => Promise<void>;
}

function statusLetter(status: DiffFile['status']): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    default:
      return 'M';
  }
}

const FolderFileDiffCard: React.FC<FolderFileDiffCardProps> = ({
  context,
  metadata,
  file,
  threads,
  theme,
  viewMode,
  splitRatio,
  onSplitRatioChange,
  collapseUnchanged,
  wordWrap,
  showResolvedThreads,
  isViewed,
  isCollapsedCard,
  eagerLoad,
  scrollRoot,
  onToggleCard,
  onToggleViewed,
  onOpenSingleFile,
  onSsoError,
  onCreateComment,
  onReplyThread,
  onToggleResolve,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const cmHostRef = useRef<HTMLDivElement | null>(null);
  const splitWrapRef = useRef<HTMLDivElement | null>(null);
  const [draggingSash, setDraggingSash] = useState(false);
  const [activated, setActivated] = useState(eagerLoad);

  const callbacksRef = useRef({ file, onCreateComment, onReplyThread, onToggleResolve });
  callbacksRef.current = { file, onCreateComment, onReplyThread, onToggleResolve };

  const stableCallbacks = useMemo<InlineCommentCallbacks>(
    () => ({
      onCreateComment: (line, side, body, startLine) =>
        callbacksRef.current.onCreateComment(
          callbacksRef.current.file,
          line,
          side,
          body,
          startLine
        ),
      onReplyThread: (thread, body) => callbacksRef.current.onReplyThread(thread, body),
      onToggleResolve: (thread) => callbacksRef.current.onToggleResolve(thread),
    }),
    []
  );

  const handleSashMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = splitWrapRef.current;
    if (!container) return;

    setDraggingSash(true);
    const updateFromClientX = (clientX: number) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.min(0.85, Math.max(0.15, (clientX - rect.left) / rect.width));
      onSplitRatioChange(ratio);
    };

    const onMove = (moveEvent: MouseEvent) => updateFromClientX(moveEvent.clientX);
    const onUp = () => {
      setDraggingSash(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const [contentState, setContentState] = useState<{
    loading: boolean;
    content: FileDiffContent | null;
    error: string | null;
  }>({ loading: false, content: null, error: null });
  const [unanchoredThreads, setUnanchoredThreads] = useState<ReviewThread[]>([]);

  const languageExt = useMemo(() => getLanguageExtension(file.path), [file.path]);

  // Lazily activate cards as they approach the viewport
  useEffect(() => {
    if (activated || isCollapsedCard) return;
    const el = cardRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setActivated(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setActivated(true);
          observer.disconnect();
        }
      },
      { root: scrollRoot, rootMargin: '500px 0px' }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [activated, isCollapsedCard, scrollRoot]);

  // Fetch file blobs once activated
  useEffect(() => {
    if (!activated || isCollapsedCard || file.isBinary || file.isGenerated || file.diffHiddenReason) return;

    let cancelled = false;
    setContentState((prev) =>
      prev.content ? prev : { loading: true, content: null, error: null }
    );

    loadFileDiffContent(context, metadata, file)
      .then((content) => {
        if (!cancelled) {
          setContentState({ loading: false, content, error: null });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof SsoSessionError) {
          onSsoError(err.message);
        }
        setContentState({
          loading: false,
          content: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activated, isCollapsedCard, context, metadata, file, onSsoError]);

  // Mount CodeMirror 6 in collapsed mode (unchanged regions collapsed around hunks)
  useEffect(() => {
    const host = cmHostRef.current;
    const content = contentState.content;
    if (!host || !content || isCollapsedCard || file.isBinary || file.isGenerated || file.diffHiddenReason) {
      return;
    }

    host.innerHTML = '';

    const rootNode = host.getRootNode();
    const cmRoot: Document | ShadowRoot =
      rootNode instanceof ShadowRoot ? rootNode : document;

    const baseExtensions: Extension[] = [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      lineNumbers(),
      highlightSpecialChars(),
      ...createAdoDiffThemeExtensions(theme),
      languageExt,
    ];

    if (wordWrap) {
      baseExtensions.push(EditorView.lineWrapping);
    }

    const collapseConfig = collapseUnchanged ? { margin: 3, minSize: 4 } : undefined;
    const modifiedLineCount = content.modified ? content.modified.split('\n').length : 1;
    const originalLineCount = content.original ? content.original.split('\n').length : 1;

    const rightThreads = threads.filter((t) => t.side !== 'left');
    const leftThreads = threads.filter((t) => t.side === 'left');

    const rightWidgets = createInlineThreadsExtension(
      viewMode === 'split' ? rightThreads : threads,
      modifiedLineCount,
      showResolvedThreads,
      stableCallbacks
    );
    const leftWidgets =
      viewMode === 'split'
        ? createInlineThreadsExtension(
            leftThreads,
            originalLineCount,
            showResolvedThreads,
            stableCallbacks
          )
        : { extension: [], unanchoredThreads: [] };

    setUnanchoredThreads([
      ...leftWidgets.unanchoredThreads,
      ...rightWidgets.unanchoredThreads,
    ]);

    if (viewMode === 'split') {
      const mergeView = new MergeView({
        parent: host,
        root: cmRoot,
        a: {
          doc: content.original,
          extensions: [
            ...baseExtensions,
            createCommentGutterAndComposerExtension('left', stableCallbacks),
            leftWidgets.extension,
          ],
        },
        b: {
          doc: content.modified,
          extensions: [
            ...baseExtensions,
            createCommentGutterAndComposerExtension('right', stableCallbacks),
            rightWidgets.extension,
          ],
        },
        highlightChanges: true,
        gutter: true,
        collapseUnchanged: collapseConfig,
      });

      return () => {
        mergeView.destroy();
      };
    }

    const inlineView = new EditorView({
      parent: host,
      root: cmRoot,
      state: EditorState.create({
        doc: content.modified,
        extensions: [
          ...baseExtensions,
          createCommentGutterAndComposerExtension('right', stableCallbacks),
          rightWidgets.extension,
          unifiedMergeView({
            original: content.original,
            highlightChanges: true,
            gutter: true,
            mergeControls: false,
            syntaxHighlightDeletions: true,
            collapseUnchanged: collapseConfig,
          }),
        ],
      }),
    });

    return () => {
      inlineView.destroy();
    };
  }, [
    contentState.content,
    isCollapsedCard,
    file.isBinary,
    file.isGenerated,
    file.diffHiddenReason,
    theme,
    viewMode,
    collapseUnchanged,
    wordWrap,
    languageExt,
    threads,
    showResolvedThreads,
  ]);

  const activeThreads = threads.filter((t) => !t.isResolved).length;

  return (
    <section ref={cardRef} className="ado-folder-file-card">
      <div className="ado-folder-file-card-header">
        <div className="ado-folder-file-card-left">
          <button
            type="button"
            className="ado-folder-chevron-btn"
            onClick={onToggleCard}
            title={isCollapsedCard ? 'Expand file diff' : 'Collapse file diff'}
          >
            {isCollapsedCard ? '▸' : '▾'}
          </button>
          <span className={`ado-status-tag ado-status-${file.status}`}>
            {statusLetter(file.status)}
          </span>
          <button
            type="button"
            className="ado-file-card-path-btn"
            onClick={onOpenSingleFile}
            title="Open single file in full context"
          >
            {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          </button>
          {file.additions > 0 && <span className="ado-stat-add">+{file.additions}</span>}
          {file.deletions > 0 && <span className="ado-stat-del">-{file.deletions}</span>}
          {threads.length > 0 && (
            <span
              className={`ado-thread-pill ${
                activeThreads === 0 ? 'ado-thread-pill-resolved' : ''
              }`}
            >
              {activeThreads > 0 ? `${activeThreads} active` : `✓${threads.length}`}
            </span>
          )}
        </div>

        <div className="ado-folder-file-card-right">
          <button
            type="button"
            className="ado-link-btn"
            onClick={onOpenSingleFile}
            title="Switch to full-context view for this file"
          >
            Full file
          </button>
          <label className="ado-viewed-toggle">
            <input type="checkbox" checked={isViewed} onChange={onToggleViewed} />
            <span>Viewed</span>
          </label>
        </div>
      </div>

      {!isCollapsedCard && (
        <div className="ado-folder-file-card-body">
          {unanchoredThreads.length > 0 && (
            <div className="ado-file-threads-banner">
              {unanchoredThreads.map((thread) => (
                <div key={thread.id} className="ado-thread-card">
                  <div className="ado-thread-header">
                    <span>{thread.line ? `Line ${thread.line}` : 'File comment'}</span>
                    <span>{thread.isResolved ? 'Resolved' : 'Active'}</span>
                  </div>
                  {thread.comments.map((comment) => (
                    <div key={comment.id} className="ado-comment">
                      <div className="ado-comment-meta">
                        <strong>{comment.author}</strong>
                        {comment.timestamp ? ` · ${comment.timestamp}` : ''}
                      </div>
                      <div>{comment.body}</div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {file.isGenerated || file.diffHiddenReason ? (
            <div className="ado-card-placeholder">{file.diffHiddenReason ?? 'Generated file. Diff hidden by default on GitHub.'}</div>
          ) : file.isBinary ? (
            <div className="ado-card-placeholder">Binary file changed ({file.status}).</div>
          ) : !activated || contentState.loading ? (
            <div className="ado-card-placeholder">Loading diff...</div>
          ) : contentState.error ? (
            <div className="ado-card-placeholder">
              <strong>Failed to load file:</strong> {contentState.error}
            </div>
          ) : (
            <div ref={splitWrapRef} className="ado-multi-cm-host-wrap">
              <div
                ref={cmHostRef}
                className={`ado-multi-cm-host ${viewMode === 'split' ? 'is-split' : 'is-inline'}`}
              />
              {viewMode === 'split' && (
                <div
                  className={`ado-diff-sash ${draggingSash ? 'is-dragging' : ''}`}
                  role="separator"
                  aria-orientation="vertical"
                  title="Drag to resize left/right diff panes (double-click to reset 50/50)"
                  style={{ left: `calc(${(splitRatio * 100).toFixed(2)}% - 3px)` }}
                  onMouseDown={handleSashMouseDown}
                  onDoubleClick={() => onSplitRatioChange(0.5)}
                />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};

export const FolderDiffViewer: React.FC<FolderDiffViewerProps> = ({
  context,
  metadata,
  folderPath,
  rootLabel,
  files,
  allThreads,
  theme,
  viewMode,
  onViewModeChange,
  splitRatio,
  onSplitRatioChange,
  wordWrap,
  onWordWrapChange,
  showResolvedThreads,
  onShowResolvedThreadsChange,
  viewedFiles,
  onToggleViewed,
  onOpenSingleFile,
  onSsoError,
  onCreateComment,
  onReplyThread,
  onToggleResolve,
}) => {
  const [collapsedCards, setCollapsedCards] = useState<Set<string>>(new Set());
  const [folderCollapseUnchanged, setFolderCollapseUnchanged] = useState(true);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    setCollapsedCards(new Set());
    setFolderCollapseUnchanged(true);
    scrollRoot?.scrollTo({ top: 0 });
  }, [folderPath, scrollRoot]);

  const threadsByPath = useMemo(() => {
    const map = new Map<string, ReviewThread[]>();
    for (const thread of allThreads) {
      const list = map.get(thread.path) ?? [];
      list.push(thread);
      map.set(thread.path, list);
    }
    return map;
  }, [allThreads]);

  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);
  const resolvedCount = files.reduce(
    (sum, f) => sum + (threadsByPath.get(f.path)?.filter((t) => t.isResolved).length ?? 0),
    0
  );

  const toggleCard = (filePath: string) => {
    setCollapsedCards((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const allCardsCollapsed = files.length > 0 && collapsedCards.size === files.length;

  const splitCssVars = {
    '--ado-split-left': `${(splitRatio * 100).toFixed(2)}%`,
    '--ado-split-right': `${((1 - splitRatio) * 100).toFixed(2)}%`,
  } as React.CSSProperties;

  return (
    <div className="ado-diff-pane" style={splitCssVars}>
      <div className="ado-diff-toolbar">
        <div className="ado-diff-toolbar-left">
          <div className="ado-diff-path" title={folderPath || rootLabel}>
            {folderPath ? `${folderPath}/` : rootLabel}
          </div>
          <span className="ado-source-pill is-hunks">
            {files.length} file(s) · {folderCollapseUnchanged ? 'Collapsed' : 'Full context'}
          </span>
          <span className="ado-folder-totals">
            <span className="ado-stat-add">+{totalAdditions}</span>{' '}
            <span className="ado-stat-del">-{totalDeletions}</span>
          </span>
        </div>

        <div className="ado-diff-toolbar-controls">
          <select
            className="ado-select"
            aria-label="Diff view mode"
            title="Diff view mode"
            value={viewMode}
            onChange={(e) => onViewModeChange(e.target.value as DiffViewMode)}
          >
            <option value="split">Side-by-side</option>
            <option value="inline">Inline</option>
          </select>

          <select
            className="ado-select"
            aria-label="Diff context mode"
            title="Show full file context or collapse unchanged lines"
            value={folderCollapseUnchanged ? 'collapsed' : 'full'}
            onChange={(e) => setFolderCollapseUnchanged(e.target.value === 'collapsed')}
          >
            <option value="collapsed">Collapsed</option>
            <option value="full">Full context</option>
          </select>

          <button
            type="button"
            className={`ado-btn ${wordWrap ? 'ado-btn-toggled' : ''}`}
            onClick={() => onWordWrapChange(!wordWrap)}
          >
            Wrap
          </button>

          {resolvedCount > 0 && (
            <button
              type="button"
              className={`ado-btn ${showResolvedThreads ? 'ado-btn-toggled' : ''}`}
              onClick={() => onShowResolvedThreadsChange(!showResolvedThreads)}
            >
              {showResolvedThreads ? 'Hide' : 'Show'} resolved ({resolvedCount})
            </button>
          )}

          <button
            type="button"
            className="ado-btn"
            onClick={() =>
              setCollapsedCards(
                allCardsCollapsed ? new Set() : new Set(files.map((f) => f.path))
              )
            }
          >
            {allCardsCollapsed ? 'Expand all files' : 'Collapse all files'}
          </button>
        </div>
      </div>

      <div ref={setScrollRoot} className="ado-multi-scroll">
        {files.length === 0 ? (
          <div className="ado-empty">No changed files under this folder.</div>
        ) : (
          files.map((file, idx) => (
            <FolderFileDiffCard
              key={file.path}
              context={context}
              metadata={metadata}
              file={file}
              threads={threadsByPath.get(file.path) ?? []}
              theme={theme}
              viewMode={viewMode}
              splitRatio={splitRatio}
              onSplitRatioChange={onSplitRatioChange}
              collapseUnchanged={folderCollapseUnchanged}
              wordWrap={wordWrap}
              showResolvedThreads={showResolvedThreads}
              isViewed={viewedFiles.has(file.path)}
              isCollapsedCard={collapsedCards.has(file.path)}
              eagerLoad={idx < 3}
              scrollRoot={scrollRoot}
              onToggleCard={() => toggleCard(file.path)}
              onToggleViewed={() => onToggleViewed(file.path)}
              onOpenSingleFile={() => onOpenSingleFile(file.path)}
              onSsoError={onSsoError}
              onCreateComment={onCreateComment}
              onReplyThread={onReplyThread}
              onToggleResolve={onToggleResolve}
            />
          ))
        )}
      </div>
    </div>
  );
};
