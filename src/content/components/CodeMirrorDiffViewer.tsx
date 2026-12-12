import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers, highlightSpecialChars } from '@codemirror/view';
import {
  getChunks,
  goToNextChunk,
  goToPreviousChunk,
  MergeView,
  unifiedMergeView,
  type Chunk,
} from '@codemirror/merge';
import type { DiffFile, FileDiffContent, ReviewThread } from '../../types/pr';
import type { ResolvedTheme } from '../theme';
import { createAdoDiffThemeExtensions } from '../codemirror/adoTheme';
import { getLanguageExtension } from '../codemirror/languages';
import {
  createCommentGutterAndComposerExtension,
  createInlineThreadsExtension,
  type InlineCommentCallbacks,
} from '../codemirror/threadWidgets';
import { DiffOverviewRuler, type OverviewMarker } from './DiffOverviewRuler';

export type DiffViewMode = 'split' | 'inline';

interface CodeMirrorDiffViewerProps {
  file: DiffFile;
  baseLabel: string;
  headLabel: string;
  content: FileDiffContent | null;
  loading: boolean;
  error: string | null;
  threads: ReviewThread[];
  theme: ResolvedTheme;
  viewMode: DiffViewMode;
  onViewModeChange: (mode: DiffViewMode) => void;
  splitRatio: number;
  onSplitRatioChange: (ratio: number) => void;
  collapseUnchanged: boolean;
  onCollapseUnchangedChange: (value: boolean) => void;
  wordWrap: boolean;
  onWordWrapChange: (value: boolean) => void;
  showResolvedThreads: boolean;
  onShowResolvedThreadsChange: (value: boolean) => void;
  isViewed: boolean;
  onToggleViewed: () => void;
  hasPrevFile: boolean;
  hasNextFile: boolean;
  onPrevFile: () => void;
  onNextFile: () => void;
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

function buildOverviewMarkers(
  chunks: readonly Chunk[],
  totalLines: number,
  threads: ReviewThread[],
  showResolved: boolean,
  docForLines: (pos: number) => number
): OverviewMarker[] {
  if (totalLines <= 0) return [];
  const markers: OverviewMarker[] = [];

  for (const chunk of chunks) {
    const startLine = docForLines(chunk.fromB);
    const endLine = docForLines(chunk.endB);
    const hasA = chunk.toA > chunk.fromA;
    const hasB = chunk.toB > chunk.fromB;
    const kind: OverviewMarker['kind'] =
      hasA && hasB ? 'modified' : hasB ? 'addition' : 'deletion';

    markers.push({
      startRatio: (startLine - 1) / totalLines,
      endRatio: Math.max(startLine, endLine) / totalLines,
      kind,
    });
  }

  for (const thread of threads) {
    if (!showResolved && thread.isResolved) continue;
    if (thread.line && thread.line >= 1 && thread.line <= totalLines) {
      markers.push({
        startRatio: (thread.line - 1) / totalLines,
        endRatio: thread.line / totalLines,
        kind: 'thread',
      });
    }
  }

  return markers;
}

export const CodeMirrorDiffViewer: React.FC<CodeMirrorDiffViewerProps> = ({
  file,
  baseLabel,
  headLabel,
  content,
  loading,
  error,
  threads,
  theme,
  viewMode,
  onViewModeChange,
  splitRatio,
  onSplitRatioChange,
  collapseUnchanged,
  onCollapseUnchangedChange,
  wordWrap,
  onWordWrapChange,
  showResolvedThreads,
  onShowResolvedThreadsChange,
  isViewed,
  onToggleViewed,
  hasPrevFile,
  hasNextFile,
  onPrevFile,
  onNextFile,
  onCreateComment,
  onReplyThread,
  onToggleResolve,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const activeEditorRef = useRef<EditorView | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [chunkCount, setChunkCount] = useState(0);
  const [overviewMarkers, setOverviewMarkers] = useState<OverviewMarker[]>([]);
  const [unanchoredThreads, setUnanchoredThreads] = useState<ReviewThread[]>([]);
  const [draggingSash, setDraggingSash] = useState(false);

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
    const container = splitContainerRef.current;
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

  const splitCssVars = {
    '--ado-split-left': `${(splitRatio * 100).toFixed(2)}%`,
    '--ado-split-right': `${((1 - splitRatio) * 100).toFixed(2)}%`,
  } as React.CSSProperties;

  const languageExt = useMemo(() => getLanguageExtension(file.path), [file.path]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !content || file.isBinary || file.isGenerated || file.diffHiddenReason) {
      activeEditorRef.current = null;
      setScrollElement(null);
      setChunkCount(0);
      setOverviewMarkers([]);
      setUnanchoredThreads(
        threads.filter((t) => showResolvedThreads || !t.isResolved)
      );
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

      activeEditorRef.current = mergeView.b;
      setScrollElement(mergeView.dom);
      setChunkCount(mergeView.chunks.length);
      setOverviewMarkers(
        buildOverviewMarkers(
          mergeView.chunks,
          mergeView.b.state.doc.lines,
          threads,
          showResolvedThreads,
          (pos) =>
            mergeView.b.state.doc.lineAt(Math.min(pos, mergeView.b.state.doc.length)).number
        )
      );

      return () => {
        mergeView.destroy();
        activeEditorRef.current = null;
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

    activeEditorRef.current = inlineView;
    setScrollElement(inlineView.scrollDOM);

    const chunkInfo = getChunks(inlineView.state);
    const chunks = chunkInfo?.chunks ?? [];
    setChunkCount(chunks.length);
    setOverviewMarkers(
      buildOverviewMarkers(
        chunks,
        inlineView.state.doc.lines,
        threads,
        showResolvedThreads,
        (pos) =>
          inlineView.state.doc.lineAt(Math.min(pos, inlineView.state.doc.length)).number
      )
    );

    return () => {
      inlineView.destroy();
      activeEditorRef.current = null;
    };
  }, [
    file.path,
    file.isBinary,
    file.isGenerated,
    file.diffHiddenReason,
    content,
    theme,
    viewMode,
    collapseUnchanged,
    wordWrap,
    languageExt,
    threads,
    showResolvedThreads,
  ]);

  const handleNavigateChunk = (direction: 'next' | 'prev') => {
    const view = activeEditorRef.current;
    if (!view) return;
    const command = direction === 'next' ? goToNextChunk : goToPreviousChunk;
    const moved = command({
      state: view.state,
      dispatch: (tr) => view.dispatch(tr),
    });
    if (moved) {
      view.dispatch({
        effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' }),
      });
    }
  };

  const resolvedThreadCount = threads.filter((t) => t.isResolved).length;

  return (
    <div className="ado-diff-pane" style={splitCssVars}>
      <div className="ado-diff-toolbar">
        <div className="ado-diff-toolbar-left">
          <div className="ado-diff-path" title={file.path}>
            {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          </div>
          {content && (
            <span
              className={`ado-source-pill ${
                content.source === 'raw-blobs' ? 'is-full' : 'is-hunks'
              }`}
              title={
                content.warning ??
                'Full before/after file loaded via active browser session cookies'
              }
            >
              {content.source === 'raw-blobs' ? 'Full file' : 'Diff hunks'}
            </span>
          )}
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
            value={collapseUnchanged ? 'collapsed' : 'full'}
            onChange={(e) => onCollapseUnchangedChange(e.target.value === 'collapsed')}
          >
            <option value="full">Full context</option>
            <option value="collapsed">Collapsed</option>
          </select>

          <button
            type="button"
            className={`ado-btn ${wordWrap ? 'ado-btn-toggled' : ''}`}
            onClick={() => onWordWrapChange(!wordWrap)}
            title="Toggle line wrapping"
          >
            Wrap
          </button>

          {resolvedThreadCount > 0 && (
            <button
              type="button"
              className={`ado-btn ${showResolvedThreads ? 'ado-btn-toggled' : ''}`}
              onClick={() => onShowResolvedThreadsChange(!showResolvedThreads)}
              title="Show or hide resolved comment threads"
            >
              {showResolvedThreads ? 'Hide' : 'Show'} resolved ({resolvedThreadCount})
            </button>
          )}

          <div className="ado-nav-group">
            <button
              type="button"
              className="ado-btn"
              onClick={() => handleNavigateChunk('prev')}
              disabled={chunkCount === 0}
              title="Previous change chunk"
            >
              ↑ Change
            </button>
            <button
              type="button"
              className="ado-btn"
              onClick={() => handleNavigateChunk('next')}
              disabled={chunkCount === 0}
              title="Next change chunk"
            >
              ↓ Change ({chunkCount})
            </button>
          </div>

          <div className="ado-nav-group">
            <button
              type="button"
              className="ado-btn"
              onClick={onPrevFile}
              disabled={!hasPrevFile}
              title="Previous file"
            >
              ‹ File
            </button>
            <button
              type="button"
              className="ado-btn"
              onClick={onNextFile}
              disabled={!hasNextFile}
              title="Next file"
            >
              File ›
            </button>
          </div>

          <label className="ado-viewed-toggle" title="Track viewed state locally for this PR">
            <input type="checkbox" checked={isViewed} onChange={onToggleViewed} />
            <span>Viewed</span>
          </label>
        </div>
      </div>

      {content?.warning && (
        <div className="ado-info-banner">
          <span>{content.warning}</span>
        </div>
      )}

      {unanchoredThreads.length > 0 && (
        <div className="ado-file-threads-banner">
          <div className="ado-file-threads-title">
            File-level / Unanchored Comments ({unanchoredThreads.length})
          </div>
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

      {viewMode === 'split' && !file.isBinary && !file.isGenerated && !file.diffHiddenReason && !loading && !error && content && (
        <div className="ado-split-subheader">
          <div className="ado-split-pane-label">
            <span className="ado-pane-tag ado-pane-tag-base">Original</span>
            <span className="ado-pane-ref">{baseLabel}</span>
            {file.oldPath && file.oldPath !== file.path && (
              <span className="ado-pane-filepath">{file.oldPath}</span>
            )}
          </div>
          <div className="ado-split-pane-label">
            <span className="ado-pane-tag ado-pane-tag-head">Modified</span>
            <span className="ado-pane-ref">{headLabel}</span>
            {file.oldPath && file.oldPath !== file.path && (
              <span className="ado-pane-filepath">{file.path}</span>
            )}
          </div>
        </div>
      )}

      <div className="ado-editor-stage">
        {file.isGenerated || file.diffHiddenReason ? (
          <div className="ado-empty">{file.diffHiddenReason ?? 'Generated file. Diff hidden by default on GitHub.'}</div>
        ) : file.isBinary ? (
          <div className="ado-empty">Binary file changed ({file.status}).</div>
        ) : loading ? (
          <div className="ado-empty">Loading file content via browser session...</div>
        ) : error ? (
          <div className="ado-empty">
            <strong>Failed to load file:</strong> {error}
          </div>
        ) : (
          <>
            <div ref={splitContainerRef} className="ado-cm-host-wrap">
              <div
                ref={hostRef}
                className={`ado-cm-host ${viewMode === 'split' ? 'is-split' : 'is-inline'}`}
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
            <DiffOverviewRuler scrollElement={scrollElement} markers={overviewMarkers} />
          </>
        )}
      </div>
    </div>
  );
};
