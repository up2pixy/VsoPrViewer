import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { type Extension, RangeSetBuilder, StateEffect, type Text } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import {
  type Chunk,
  getChunks,
  getOriginalDoc,
  mergeViewSiblings,
} from '@codemirror/merge';
import { tags as t } from '@lezer/highlight';
import type { ResolvedTheme } from '../theme';

export function getChunkLineCounts(
  docA: Text | null,
  docB: Text | null,
  chunk: Chunk
): { linesA: number; linesB: number } {
  const linesA =
    chunk.fromA === chunk.toA || !docA
      ? 0
      : docA.lineAt(Math.min(chunk.endA, docA.length)).number -
        docA.lineAt(Math.min(chunk.fromA, docA.length)).number +
        1;
  const linesB =
    chunk.fromB === chunk.toB || !docB
      ? 0
      : docB.lineAt(Math.min(chunk.endB, docB.length)).number -
        docB.lineAt(Math.min(chunk.fromB, docB.length)).number +
        1;
  return { linesA, linesB };
}

/**
 * Returns true if the line should show only the full-line red/green background without an
 * additional highlight band painted over text:
 * - Any pure addition/deletion chunk
 * - Any multi-line change block (more than 1 line on either side)
 * - Any single-line replacement where the whole line changed
 */
export function shouldSuppressTextHighlight(
  lineFrom: number,
  lineTo: number,
  chunk: Chunk,
  isA: boolean,
  docA?: Text | null,
  docB?: Text | null
): boolean {
  if (isA ? chunk.fromB === chunk.toB : chunk.fromA === chunk.toA) {
    return true;
  }

  if (docA && docB) {
    const { linesA, linesB } = getChunkLineCounts(docA, docB, chunk);
    if (linesA !== 1 || linesB !== 1) {
      return true;
    }
  }

  return isWholeLineCoveredByChanges(lineFrom, lineTo, chunk, isA);
}

/**
 * Returns true if the entire line [lineFrom, lineTo] is added or removed (no unchanged text
 * remains on the line).
 */
export function isWholeLineCoveredByChanges(
  lineFrom: number,
  lineTo: number,
  chunk: Chunk,
  isA: boolean
): boolean {
  if (isA ? chunk.fromB === chunk.toB : chunk.fromA === chunk.toA) {
    return true;
  }

  const lineLen = lineTo - lineFrom;
  if (lineLen <= 0) return true;

  const base = isA ? chunk.fromA : chunk.fromB;
  let covered = 0;
  let cursor = lineFrom;
  let crossesLineBreak = false;

  for (const ch of chunk.changes) {
    const chFrom = base + (isA ? ch.fromA : ch.fromB);
    const chTo = base + (isA ? ch.toA : ch.toB);
    if (chTo <= cursor) continue;
    if (chFrom >= lineTo) break;
    if (chFrom < lineFrom || chTo > lineTo) {
      crossesLineBreak = true;
    }
    const overlapStart = Math.max(cursor, chFrom);
    const overlapEnd = Math.min(lineTo, chTo);
    if (overlapEnd > overlapStart) {
      covered += overlapEnd - overlapStart;
      cursor = overlapEnd;
    }
  }

  if (covered >= lineLen) {
    return true;
  }

  if (crossesLineBreak && lineLen - covered <= 2 && covered / lineLen >= 0.8) {
    return true;
  }

  return false;
}

const wholeLineDeco = Decoration.line({ class: 'cm-ado-whole-line-change' });
const refreshWholeLineEffect = StateEffect.define<null>();

function getDocsForView(view: EditorView): { docA: Text | null; docB: Text | null } {
  try {
    const siblings = mergeViewSiblings(view);
    if (siblings) {
      return {
        docA: siblings.a?.state?.doc ?? null,
        docB: siblings.b?.state?.doc ?? null,
      };
    }
    return { docA: getOriginalDoc(view.state), docB: view.state.doc };
  } catch {
    return { docA: null, docB: view.state.doc };
  }
}

function markWholeDeletedChunkLines(view: EditorView): void {
  const chunkInfo = getChunks(view.state);
  const { docA, docB } = getDocsForView(view);
  const chunksWithDeletions = (chunkInfo?.chunks ?? []).filter((c) => c.toA > c.fromA);

  const deletedChunks = view.dom.querySelectorAll<HTMLElement>('.cm-deletedChunk');
  deletedChunks.forEach((chunkEl, idx) => {
    const deletedLines = chunkEl.querySelectorAll<HTMLElement>('.cm-deletedLine');
    const chunk = chunksWithDeletions[idx];

    // Multi-line block (either multiple deleted lines or paired with multiple/zero added lines)
    let isMultiOrPure = deletedLines.length > 1;
    if (!isMultiOrPure && chunk && docA && docB) {
      const { linesA, linesB } = getChunkLineCounts(docA, docB, chunk);
      if (linesA !== 1 || linesB !== 1) {
        isMultiOrPure = true;
      }
    }

    deletedLines.forEach((lineEl) => {
      if (isMultiOrPure) {
        lineEl.classList.add('cm-ado-whole-line-change');
        return;
      }

      const nodes = Array.from(lineEl.childNodes);
      if (nodes.length === 0) return;

      let hasText = false;
      const allDeleted = nodes.every((node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          return !node.textContent;
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as HTMLElement;
          if (el.textContent) hasText = true;
          return el.classList.contains('cm-deletedText');
        }
        return true;
      });

      lineEl.classList.toggle('cm-ado-whole-line-change', hasText && allDeleted);
    });
  });
}

function buildWholeLineDecorations(view: EditorView): DecorationSet {
  const chunkInfo = getChunks(view.state);
  if (!chunkInfo || chunkInfo.chunks.length === 0) {
    return Decoration.none;
  }

  const isA = chunkInfo.side === 'a';
  const { docA, docB } = getDocsForView(view);
  const builder = new RangeSetBuilder<Decoration>();

  for (const chunk of chunkInfo.chunks) {
    const from = isA ? chunk.fromA : chunk.fromB;
    const to = isA ? chunk.endA : chunk.endB;
    if (from === (isA ? chunk.toA : chunk.toB)) continue;

    const clampedFrom = Math.min(from, view.state.doc.length);
    const clampedTo = Math.min(to, view.state.doc.length);
    const startLineNum = view.state.doc.lineAt(clampedFrom).number;
    const endLineNum = view.state.doc.lineAt(clampedTo).number;
    const isMultiLineHere = endLineNum > startLineNum;

    for (let ln = startLineNum; ln <= endLineNum; ln++) {
      const line = view.state.doc.line(ln);
      if (
        isMultiLineHere ||
        shouldSuppressTextHighlight(line.from, line.to, chunk, isA, docA, docB)
      ) {
        builder.add(line.from, line.from, wholeLineDeco);
      }
    }
  }

  return builder.finish();
}

function createWholeLineHighlightSuppressorExtension(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private lastChunks: readonly Chunk[] | null;
      private hasBothDocs: boolean;
      private rafId: number | null = null;
      private destroyed = false;

      constructor(private readonly view: EditorView) {
        const { docA, docB } = getDocsForView(view);
        this.hasBothDocs = Boolean(docA && docB);
        this.lastChunks = getChunks(view.state)?.chunks ?? null;
        this.decorations = buildWholeLineDecorations(view);
        this.rafId = requestAnimationFrame(() => {
          this.rafId = null;
          if (this.destroyed) return;
          if (!this.hasBothDocs) {
            const docs = getDocsForView(this.view);
            if (docs.docA && docs.docB) {
              this.view.dispatch({ effects: refreshWholeLineEffect.of(null) });
              return;
            }
          }
          markWholeDeletedChunkLines(this.view);
        });
      }

      update(update: ViewUpdate) {
        const nextChunks = getChunks(update.state)?.chunks ?? null;
        const chunksChanged = nextChunks !== this.lastChunks;
        const { docA, docB } = getDocsForView(update.view);
        const gainedBothDocs = !this.hasBothDocs && Boolean(docA && docB);
        const manualRefresh = update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(refreshWholeLineEffect))
        );

        if (update.docChanged || chunksChanged || gainedBothDocs || manualRefresh) {
          this.lastChunks = nextChunks;
          if (gainedBothDocs || (docA && docB)) this.hasBothDocs = true;
          this.decorations = buildWholeLineDecorations(update.view);
        }
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.geometryChanged ||
          chunksChanged ||
          gainedBothDocs ||
          manualRefresh
        ) {
          markWholeDeletedChunkLines(this.view);
        }
      }

      destroy() {
        this.destroyed = true;
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
    }
  );
}

/**
 * Visual Studio / Azure DevOps Light+ syntax highlighting palette.
 */
export const adoLightHighlightStyle = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#008000' },
  { tag: [t.controlKeyword, t.moduleKeyword], color: '#af00db' },
  { tag: [t.keyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: '#0000ff' },
  { tag: [t.bool, t.null, t.atom], color: '#0000ff' },
  { tag: [t.number, t.integer, t.float], color: '#098658' },
  { tag: [t.string, t.special(t.string), t.character], color: '#a31515' },
  { tag: [t.regexp, t.escape], color: '#811f3f' },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: '#267f99' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#795e26' },
  { tag: [t.variableName, t.propertyName, t.definition(t.variableName)], color: '#001080' },
  { tag: t.tagName, color: '#800000' },
  { tag: t.attributeName, color: '#e50000' },
  { tag: t.attributeValue, color: '#0000ff' },
  { tag: [t.operator, t.punctuation, t.bracket], color: '#000000' },
  { tag: t.heading, color: '#800000', fontWeight: '600' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: '#0078d4', textDecoration: 'underline' },
]);

/**
 * Visual Studio / Azure DevOps Dark+ syntax highlighting palette.
 */
export const adoDarkHighlightStyle = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#6a9955' },
  { tag: [t.controlKeyword, t.moduleKeyword], color: '#c586c0' },
  { tag: [t.keyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: '#569cd6' },
  { tag: [t.bool, t.null, t.atom], color: '#569cd6' },
  { tag: [t.number, t.integer, t.float], color: '#b5cea8' },
  { tag: [t.string, t.special(t.string), t.character], color: '#ce9178' },
  { tag: [t.regexp, t.escape], color: '#d16969' },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: '#4ec9b0' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#dcdcaa' },
  { tag: [t.variableName, t.propertyName, t.definition(t.variableName)], color: '#9cdcfe' },
  { tag: t.tagName, color: '#569cd6' },
  { tag: t.attributeName, color: '#9cdcfe' },
  { tag: t.attributeValue, color: '#ce9178' },
  { tag: [t.operator, t.punctuation, t.bracket], color: '#d4d4d4' },
  { tag: t.heading, color: '#569cd6', fontWeight: '600' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: '#4da6ff', textDecoration: 'underline' },
]);

/**
 * Azure DevOps styled (Monaco-like) light diff editor theme for CodeMirror 6.
 */
export const adoLightEditorTheme = EditorView.theme({
  '&': {
    fontSize: '12px',
    lineHeight: '19px',
    fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
    backgroundColor: '#ffffff',
    color: '#1e1e1e',
  },
  '.cm-scroller': {
    fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
    lineHeight: '19px',
  },
  '.cm-content': {
    padding: '4px 0',
    caretColor: '#000000',
  },
  '.cm-line': {
    padding: '0 8px 0 6px',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: '#add6ff !important',
  },
  '.cm-gutters': {
    backgroundColor: '#ffffff',
    color: '#6e7781',
    borderRight: '1px solid #ecebe9',
    userSelect: 'none',
    overflow: 'visible !important',
  },
  '.cm-gutter.cm-ado-comment-gutter': {
    width: '0px',
    minWidth: '0px',
    overflow: 'visible !important',
    position: 'relative',
    zIndex: '20',
  },
  '.cm-gutter.cm-ado-comment-gutter .cm-gutterElement': {
    position: 'relative',
    width: '0px',
    overflow: 'visible !important',
    padding: '0',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 10px 0 8px',
    minWidth: '42px',
    fontSize: '12px',
    color: '#6e7781',
  },
  '.cm-changeGutter': {
    width: '4px',
    paddingLeft: '0',
    marginRight: '2px',
  },

  // --- Side-by-Side LEFT pane (Original / Deletions) ---
  '&.cm-merge-a .cm-changedLine': {
    backgroundColor: 'rgba(255, 0, 0, 0.10)',
  },
  '&.cm-merge-a .cm-changedText': {
    backgroundColor: 'rgba(255, 0, 0, 0.24)',
    backgroundImage: 'none',
    borderRadius: '2px',
  },
  '&.cm-merge-a .cm-changedLineGutter': {
    backgroundColor: '#d13438',
  },

  // --- Side-by-Side RIGHT pane & Inline Additions ---
  '&.cm-merge-b .cm-changedLine': {
    backgroundColor: 'rgba(155, 185, 85, 0.20)',
  },
  '&.cm-merge-b .cm-changedText': {
    backgroundColor: 'rgba(155, 185, 85, 0.48)',
    backgroundImage: 'none',
    borderRadius: '2px',
  },
  '&.cm-merge-b .cm-changedLineGutter': {
    backgroundColor: '#388a34',
  },

  // --- Inline Mode Deleted Chunks ---
  '.cm-deletedChunk': {
    backgroundColor: 'rgba(255, 0, 0, 0.10)',
    paddingLeft: '6px',
    paddingRight: '8px',
  },
  '.cm-deletedChunk .cm-deletedLine': {
    textDecoration: 'none',
  },
  '.cm-deletedChunk .cm-deletedText, .cm-deletedChunk del': {
    backgroundColor: 'rgba(255, 0, 0, 0.24)',
    backgroundImage: 'none',
    textDecoration: 'none',
    borderRadius: '2px',
  },
  '.cm-deletedLineGutter': {
    backgroundColor: '#d13438',
  },
  '.cm-inlineChangedLine': {
    backgroundColor: 'rgba(155, 185, 85, 0.20)',
  },
  '.cm-inlineChangedLineGutter': {
    backgroundColor: '#388a34',
  },

  // --- Suppress extra text highlight on whole-line additions/deletions & multi-line blocks ---
  '&.cm-merge-a .cm-ado-whole-line-change .cm-changedText, &.cm-merge-b .cm-ado-whole-line-change .cm-changedText, .cm-ado-whole-line-change .cm-changedText, .cm-deletedChunk .cm-ado-whole-line-change .cm-deletedText, .cm-deletedChunk .cm-ado-whole-line-change del':
    {
      backgroundColor: 'transparent !important',
      backgroundImage: 'none !important',
    },

  // --- Diagonal Hatched Spacer for Side-by-Side Alignment ---
  '.cm-mergeSpacer': {
    backgroundColor: '#fafafa',
    backgroundImage:
      'repeating-linear-gradient(-45deg, rgba(0, 0, 0, 0.045), rgba(0, 0, 0, 0.045) 4px, transparent 4px, transparent 8px)',
  },

  // --- Collapsed Unchanged Lines Expander ---
  '.cm-collapsedLines': {
    backgroundColor: '#f3f2f1',
    backgroundImage: 'none',
    color: '#605e5c',
    borderTop: '1px solid #e1dfdd',
    borderBottom: '1px solid #e1dfdd',
    padding: '3px 12px',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    fontSize: '11px',
    fontWeight: '600',
    lineHeight: '18px',
    cursor: 'pointer',
  },
  '.cm-collapsedLines:hover': {
    backgroundColor: '#e8f3fc',
    color: '#0078d4',
  },
});

/**
 * Azure DevOps styled (VS Dark+) dark diff editor theme for CodeMirror 6.
 */
export const adoDarkEditorTheme = EditorView.theme(
  {
    '&': {
      fontSize: '12px',
      lineHeight: '19px',
      fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
      backgroundColor: '#1e1e1e',
      color: '#d4d4d4',
    },
    '.cm-scroller': {
      fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
      lineHeight: '19px',
    },
    '.cm-content': {
      padding: '4px 0',
      caretColor: '#aeafad',
    },
    '.cm-line': {
      padding: '0 8px 0 6px',
    },
    '.cm-selectionBackground, ::selection': {
      backgroundColor: '#264f78 !important',
    },
    '.cm-gutters': {
      backgroundColor: '#1e1e1e',
      color: '#858585',
      borderRight: '1px solid #333333',
      userSelect: 'none',
      overflow: 'visible !important',
    },
    '.cm-gutter.cm-ado-comment-gutter': {
      width: '0px',
      minWidth: '0px',
      overflow: 'visible !important',
      position: 'relative',
      zIndex: '20',
    },
    '.cm-gutter.cm-ado-comment-gutter .cm-gutterElement': {
      position: 'relative',
      width: '0px',
      overflow: 'visible !important',
      padding: '0',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 10px 0 8px',
      minWidth: '42px',
      fontSize: '12px',
      color: '#858585',
    },
    '.cm-changeGutter': {
      width: '4px',
      paddingLeft: '0',
      marginRight: '2px',
    },

    // --- Dark Side-by-Side LEFT pane (Original / Deletions) ---
    '&.cm-merge-a .cm-changedLine': {
      backgroundColor: 'rgba(255, 0, 0, 0.16)',
    },
    '&.cm-merge-a .cm-changedText': {
      backgroundColor: 'rgba(255, 0, 0, 0.36)',
      backgroundImage: 'none',
      borderRadius: '2px',
    },
    '&.cm-merge-a .cm-changedLineGutter': {
      backgroundColor: '#f14c4c',
    },

    // --- Dark Side-by-Side RIGHT pane & Inline Additions ---
    '&.cm-merge-b .cm-changedLine': {
      backgroundColor: 'rgba(155, 185, 85, 0.16)',
    },
    '&.cm-merge-b .cm-changedText': {
      backgroundColor: 'rgba(155, 185, 85, 0.36)',
      backgroundImage: 'none',
      borderRadius: '2px',
    },
    '&.cm-merge-b .cm-changedLineGutter': {
      backgroundColor: '#52a847',
    },

    // --- Dark Inline Mode Deleted Chunks ---
    '.cm-deletedChunk': {
      backgroundColor: 'rgba(255, 0, 0, 0.16)',
      paddingLeft: '6px',
      paddingRight: '8px',
    },
    '.cm-deletedChunk .cm-deletedLine': {
      textDecoration: 'none',
    },
    '.cm-deletedChunk .cm-deletedText, .cm-deletedChunk del': {
      backgroundColor: 'rgba(255, 0, 0, 0.36)',
      backgroundImage: 'none',
      textDecoration: 'none',
      borderRadius: '2px',
    },
    '.cm-deletedLineGutter': {
      backgroundColor: '#f14c4c',
    },
    '.cm-inlineChangedLine': {
      backgroundColor: 'rgba(155, 185, 85, 0.16)',
    },
    '.cm-inlineChangedLineGutter': {
      backgroundColor: '#52a847',
    },

    // --- Suppress extra text highlight on whole-line additions/deletions & multi-line blocks ---
    '&.cm-merge-a .cm-ado-whole-line-change .cm-changedText, &.cm-merge-b .cm-ado-whole-line-change .cm-changedText, .cm-ado-whole-line-change .cm-changedText, .cm-deletedChunk .cm-ado-whole-line-change .cm-deletedText, .cm-deletedChunk .cm-ado-whole-line-change del':
      {
        backgroundColor: 'transparent !important',
        backgroundImage: 'none !important',
      },

    // --- Dark Diagonal Hatched Spacer ---
    '.cm-mergeSpacer': {
      backgroundColor: '#252526',
      backgroundImage:
        'repeating-linear-gradient(-45deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.055) 4px, transparent 4px, transparent 8px)',
    },

    // --- Dark Collapsed Unchanged Lines Expander ---
    '.cm-collapsedLines': {
      backgroundColor: '#252526',
      backgroundImage: 'none',
      color: '#a6a6a6',
      borderTop: '1px solid #3c3c3c',
      borderBottom: '1px solid #3c3c3c',
      padding: '3px 12px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: '11px',
      fontWeight: '600',
      lineHeight: '18px',
      cursor: 'pointer',
    },
    '.cm-collapsedLines:hover': {
      backgroundColor: '#2a2d2e',
      color: '#6cb8f6',
    },
  },
  { dark: true }
);

export function createAdoDiffThemeExtensions(theme: ResolvedTheme = 'light'): Extension[] {
  const wholeLineSuppressor = createWholeLineHighlightSuppressorExtension();
  if (theme === 'dark') {
    return [
      syntaxHighlighting(adoDarkHighlightStyle, { fallback: true }),
      adoDarkEditorTheme,
      wholeLineSuppressor,
    ];
  }
  return [
    syntaxHighlighting(adoLightHighlightStyle, { fallback: true }),
    adoLightEditorTheme,
    wholeLineSuppressor,
  ];
}
