import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers, highlightSpecialChars } from '@codemirror/view';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import {
  getChunks,
  goToNextChunk,
  goToPreviousChunk,
  MergeView,
  unifiedMergeView,
  type Chunk,
} from '@codemirror/merge';
import type { DiffFile, FileDiffContent, ReviewThread } from '../../types/pr';
import { getLanguageExtension } from '../codemirror/languages';
import { createInlineThreadsExtension } from '../codemirror/threadWidgets';
import { DiffOverviewRuler, type OverviewMarker } from './DiffOverviewRuler';

export type DiffViewMode = 'split' | 'inline';

interface CodeMirrorDiffViewerProps {
  file: DiffFile;
  content: FileDiffContent | null;
  loading: boolean;
  error: string | null;
  threads: ReviewThread[];
  viewMode: DiffViewMode;
  onViewModeChange: (mode: DiffViewMode) => void;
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
}

const adoEditorTheme = EditorView.theme({
  '&': {
    fontSize: '12px',
    fontFamily: 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace',
    backgroundColor: '#ffffff',
    color: '#1f2328',
  },
  '.cm-content': {
    padding: '6px 0',
  },
  '.cm-gutters': {
    backgroundColor: '#faf9f8',
    color: '#8a8886',
    borderRight: '1px solid #edebe9',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 8px 0 6px',
    minWidth: '38px',
  },
  '.cm-collapsedLines': {
    backgroundColor: '#eff6fc',
    color: '#005a9e',
    borderTop: '1px solid #deecf9',
    borderBottom: '1px solid #deecf9',
    padding: '4px 12px',
    fontSize: '11px',
    fontWeight: '600',
    cursor: 'pointer',
  },
  '.cm-changedLine': {
    backgroundColor: 'rgba(46, 160, 67, 0.14)',
  },
  '.cm-changedText': {
    backgroundColor: 'rgba(46, 160, 67, 0.3)',
  },
  '.cm-deletedChunk': {
    backgroundColor: 'rgba(248, 81, 73, 0.14)',
  },
  '.cm-deletedChunk del': {
    backgroundColor: 'rgba(248, 81, 73, 0.3)',
    textDecoration: 'none',
  },
  '.cm-merge-a .cm-changedLine': {
    backgroundColor: 'rgba(248, 81, 73, 0.14)',
  },
  '.cm-merge-a .cm-changedText': {
    backgroundColor: 'rgba(248, 81, 73, 0.3)',
  },
  '.cm-merge-b .cm-changedLine': {
    backgroundColor: 'rgba(46, 160, 67, 0.14)',
  },
  '.cm-merge-b .cm-changedText': {
    backgroundColor: 'rgba(46, 160, 67, 0.3)',
  },
  '.cm-changedLineGutter': {
    backgroundColor: '#0078d4',
  },
});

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
  content,
  loading,
  error,
  threads,
  viewMode,
  onViewModeChange,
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
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const activeEditorRef = useRef<EditorView | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [chunkCount, setChunkCount] = useState(0);
  const [overviewMarkers, setOverviewMarkers] = useState<OverviewMarker[]>([]);
  const [unanchoredThreads, setUnanchoredThreads] = useState<ReviewThread[]>([]);

  const languageExt = useMemo(() => getLanguageExtension(file.path), [file.path]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !content || file.isBinary) {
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
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      adoEditorTheme,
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
      showResolvedThreads
    );

    const leftWidgets =
      viewMode === 'split'
        ? createInlineThreadsExtension(leftThreads, originalLineCount, showResolvedThreads)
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
          extensions: [...baseExtensions, leftWidgets.extension],
        },
        b: {
          doc: content.modified,
          extensions: [...baseExtensions, rightWidgets.extension],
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
    content,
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
    <div className="ado-diff-pane">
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
          <div className="ado-segmented" role="group" aria-label="Diff layout">
            <button
              type="button"
              className={`ado-seg-btn ${viewMode === 'split' ? 'is-active' : ''}`}
              onClick={() => onViewModeChange('split')}
            >
              Side-by-side
            </button>
            <button
              type="button"
              className={`ado-seg-btn ${viewMode === 'inline' ? 'is-active' : ''}`}
              onClick={() => onViewModeChange('inline')}
            >
              Inline
            </button>
          </div>

          <button
            type="button"
            className={`ado-btn ${collapseUnchanged ? 'ado-btn-toggled' : ''}`}
            onClick={() => onCollapseUnchangedChange(!collapseUnchanged)}
            title="Toggle collapsing unchanged lines around diff hunks"
          >
            {collapseUnchanged ? 'Collapsed' : 'Full context'}
          </button>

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

      <div className="ado-editor-stage">
        {file.isBinary ? (
          <div className="ado-empty">Binary file changed ({file.status}).</div>
        ) : loading ? (
          <div className="ado-empty">Loading file content via browser session...</div>
        ) : error ? (
          <div className="ado-empty">
            <strong>Failed to load file:</strong> {error}
          </div>
        ) : (
          <>
            <div
              ref={hostRef}
              className={`ado-cm-host ${viewMode === 'split' ? 'is-split' : 'is-inline'}`}
            />
            <DiffOverviewRuler scrollElement={scrollElement} markers={overviewMarkers} />
          </>
        )}
      </div>
    </div>
  );
};
