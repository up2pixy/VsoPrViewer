import {
  type EditorState,
  type Extension,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  gutter,
  GutterMarker,
  WidgetType,
} from '@codemirror/view';
import type { ReviewThread } from '../../types/pr';

export interface InlineCommentCallbacks {
  onCreateComment: (
    line: number,
    side: 'left' | 'right',
    body: string,
    startLine?: number
  ) => Promise<void>;
  onReplyThread: (thread: ReviewThread, body: string) => Promise<void>;
  onToggleResolve: (thread: ReviewThread) => Promise<void>;
}

export interface DraftCommentRange {
  startLine: number;
  endLine: number;
}

const setDraftCommentRangeEffect = StateEffect.define<DraftCommentRange | null>();
const setHoveredLineEffect = StateEffect.define<number | null>();

/**
 * Extracts the 1-based line range covered by the active non-empty CodeMirror selection,
 * excluding a trailing column-0 line boundary when dragging past a newline.
 */
export function getSelectedLineRange(state: EditorState): DraftCommentRange | null {
  const sel = state.selection.main;
  if (sel.empty) return null;

  const startLine = state.doc.lineAt(sel.from).number;
  const endLineObj = state.doc.lineAt(sel.to);
  const endLine =
    sel.to > sel.from && sel.to === endLineObj.from && endLineObj.number > startLine
      ? endLineObj.number - 1
      : endLineObj.number;

  return { startLine, endLine };
}

/**
 * Resolves the comment line range when clicking `+` on a line:
 * - If Shift is held with an existing draft range, extends that range to `clickedLine`.
 * - If the user has a multi-line text selection in the editor containing `clickedLine`,
 *   associates the comment with that full multi-line selection.
 * - Otherwise targets the single `clickedLine`.
 */
export function resolveCommentLineRange(
  clickedLine: number,
  selectedRange: DraftCommentRange | null,
  existingDraft: DraftCommentRange | null,
  shiftKey: boolean
): DraftCommentRange {
  if (shiftKey && existingDraft) {
    return {
      startLine: Math.min(existingDraft.startLine, clickedLine),
      endLine: Math.max(existingDraft.endLine, clickedLine),
    };
  }

  if (
    selectedRange &&
    selectedRange.endLine > selectedRange.startLine &&
    clickedLine >= selectedRange.startLine &&
    clickedLine <= selectedRange.endLine
  ) {
    return {
      startLine: selectedRange.startLine,
      endLine: selectedRange.endLine,
    };
  }

  return { startLine: clickedLine, endLine: clickedLine };
}

function formatLineLabel(startLine: number | undefined, endLine: number | null): string {
  if (endLine === null) return 'Review thread';
  if (startLine !== undefined && startLine < endLine) {
    return `Review thread · Lines ${startLine}–${endLine}`;
  }
  return `Review thread · Line ${endLine}`;
}

function formatTimestamp(ts?: string): string {
  if (!ts) return '';
  const parsed = Date.parse(ts);
  if (Number.isNaN(parsed)) return ts;
  return new Date(parsed).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

class ReviewThreadWidget extends WidgetType {
  constructor(
    private readonly thread: ReviewThread,
    private readonly callbacks: InlineCommentCallbacks
  ) {
    super();
  }

  eq(other: ReviewThreadWidget): boolean {
    return (
      this.thread.id === other.thread.id &&
      this.thread.isResolved === other.thread.isResolved &&
      this.thread.comments.length === other.thread.comments.length &&
      Boolean(this.thread.replyForm) === Boolean(other.thread.replyForm) &&
      Boolean(this.thread.resolveForm) === Boolean(other.thread.resolveForm)
    );
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = `cm-ado-thread-widget ${
      this.thread.isResolved ? 'cm-ado-thread-resolved' : 'cm-ado-thread-active'
    }`;

    const header = document.createElement('div');
    header.className = 'cm-ado-thread-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'cm-ado-thread-title-wrap';

    const title = document.createElement('span');
    title.textContent = formatLineLabel(this.thread.startLine, this.thread.line);
    titleWrap.appendChild(title);

    if (this.thread.isOutdated) {
      const outdated = document.createElement('span');
      outdated.className = 'cm-ado-thread-status is-outdated';
      outdated.textContent = 'Outdated';
      titleWrap.appendChild(outdated);
    }

    const actionsWrap = document.createElement('div');
    actionsWrap.className = 'cm-ado-thread-header-actions';

    const badge = document.createElement('span');
    badge.className = `cm-ado-thread-status ${
      this.thread.isResolved ? 'is-resolved' : 'is-active'
    }`;
    badge.textContent = this.thread.isResolved ? 'Resolved' : 'Active';
    actionsWrap.appendChild(badge);

    if (this.thread.resolveForm) {
      const resolveBtn = document.createElement('button');
      resolveBtn.type = 'button';
      resolveBtn.className = 'cm-ado-mini-btn';
      resolveBtn.textContent = this.thread.isResolved ? 'Reopen' : 'Resolve';
      resolveBtn.addEventListener('click', async () => {
        resolveBtn.disabled = true;
        resolveBtn.textContent = this.thread.isResolved ? 'Reopening...' : 'Resolving...';
        try {
          await this.callbacks.onToggleResolve(this.thread);
        } catch (err) {
          resolveBtn.disabled = false;
          resolveBtn.textContent = this.thread.isResolved ? 'Reopen' : 'Resolve';
          errorBox.textContent = err instanceof Error ? err.message : String(err);
          errorBox.style.display = 'block';
        }
      });
      actionsWrap.appendChild(resolveBtn);
    }

    header.append(titleWrap, actionsWrap);
    wrapper.appendChild(header);

    for (const comment of this.thread.comments) {
      const item = document.createElement('div');
      item.className = 'cm-ado-thread-comment';

      const meta = document.createElement('div');
      meta.className = 'cm-ado-thread-meta';

      const author = document.createElement('strong');
      author.textContent = comment.author;
      meta.appendChild(author);

      const tsLabel = formatTimestamp(comment.timestamp);
      if (tsLabel) {
        const ts = document.createElement('span');
        ts.textContent = ` · ${tsLabel}`;
        meta.appendChild(ts);
      }

      const body = document.createElement('div');
      body.className = 'cm-ado-thread-body';
      body.textContent = comment.body;

      item.append(meta, body);
      wrapper.appendChild(item);
    }

    const errorBox = document.createElement('div');
    errorBox.className = 'cm-ado-composer-error';
    errorBox.style.display = 'none';
    wrapper.appendChild(errorBox);

    // Interactive Reply Box
    if (this.thread.replyForm) {
      const replyFooter = document.createElement('div');
      replyFooter.className = 'cm-ado-reply-footer';

      const triggerBtn = document.createElement('button');
      triggerBtn.type = 'button';
      triggerBtn.className = 'cm-ado-reply-trigger';
      triggerBtn.textContent = 'Reply...';

      const formWrap = document.createElement('div');
      formWrap.className = 'cm-ado-composer-box';
      formWrap.style.display = 'none';

      const textarea = document.createElement('textarea');
      textarea.className = 'cm-ado-composer-textarea';
      textarea.rows = 3;
      textarea.placeholder = 'Write a reply... (Ctrl+Enter to submit)';

      const btnRow = document.createElement('div');
      btnRow.className = 'cm-ado-composer-actions';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'cm-ado-mini-btn';
      cancelBtn.textContent = 'Cancel';

      const submitBtn = document.createElement('button');
      submitBtn.type = 'button';
      submitBtn.className = 'cm-ado-mini-btn is-primary';
      submitBtn.textContent = 'Reply';

      const submitReply = async () => {
        const text = textarea.value.trim();
        if (!text) return;
        submitBtn.disabled = true;
        cancelBtn.disabled = true;
        textarea.disabled = true;
        submitBtn.textContent = 'Posting...';
        errorBox.style.display = 'none';

        try {
          await this.callbacks.onReplyThread(this.thread, text);
          textarea.value = '';
          formWrap.style.display = 'none';
          triggerBtn.style.display = 'block';
        } catch (err) {
          errorBox.textContent = err instanceof Error ? err.message : String(err);
          errorBox.style.display = 'block';
        } finally {
          submitBtn.disabled = false;
          cancelBtn.disabled = false;
          textarea.disabled = false;
          submitBtn.textContent = 'Reply';
        }
      };

      triggerBtn.addEventListener('click', () => {
        triggerBtn.style.display = 'none';
        formWrap.style.display = 'block';
        textarea.focus();
      });

      cancelBtn.addEventListener('click', () => {
        formWrap.style.display = 'none';
        triggerBtn.style.display = 'block';
        errorBox.style.display = 'none';
      });

      submitBtn.addEventListener('click', () => {
        void submitReply();
      });

      textarea.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          void submitReply();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelBtn.click();
        }
      });

      btnRow.append(cancelBtn, submitBtn);
      formWrap.append(textarea, btnRow);
      replyFooter.append(triggerBtn, formWrap);
      wrapper.appendChild(replyFooter);
    }

    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class NewCommentComposerWidget extends WidgetType {
  constructor(
    private readonly range: DraftCommentRange,
    private readonly side: 'left' | 'right',
    private readonly callbacks: InlineCommentCallbacks
  ) {
    super();
  }

  eq(other: NewCommentComposerWidget): boolean {
    return (
      this.range.startLine === other.range.startLine &&
      this.range.endLine === other.range.endLine &&
      this.side === other.side
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const { startLine, endLine } = this.range;
    const isMultiLine = endLine > startLine;
    const lineCount = endLine - startLine + 1;

    const wrapper = document.createElement('div');
    wrapper.className = 'cm-ado-thread-widget cm-ado-draft-widget';

    const header = document.createElement('div');
    header.className = 'cm-ado-thread-header';
    const title = document.createElement('span');
    const sideLabel = this.side === 'left' ? 'Original' : 'Modified';
    title.textContent = isMultiLine
      ? `New comment · Lines ${startLine}–${endLine} (${lineCount} lines · ${sideLabel})`
      : `New comment · Line ${endLine} (${sideLabel})`;
    header.appendChild(title);

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'cm-ado-composer-box';

    const textarea = document.createElement('textarea');
    textarea.className = 'cm-ado-composer-textarea';
    textarea.rows = 3;
    textarea.placeholder = isMultiLine
      ? `Comment on lines ${startLine}–${endLine}... (Ctrl+Enter to post)`
      : `Comment on line ${endLine}... (Ctrl+Enter to post)`;

    const errorBox = document.createElement('div');
    errorBox.className = 'cm-ado-composer-error';
    errorBox.style.display = 'none';

    const footerRow = document.createElement('div');
    footerRow.className = 'cm-ado-composer-footer';

    const hint = document.createElement('span');
    hint.className = 'cm-ado-composer-hint';
    hint.textContent = 'Select multiple lines or drag + to comment on a range';

    const actions = document.createElement('div');
    actions.className = 'cm-ado-composer-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'cm-ado-mini-btn';
    cancelBtn.textContent = 'Cancel';

    const postBtn = document.createElement('button');
    postBtn.type = 'button';
    postBtn.className = 'cm-ado-mini-btn is-primary';
    postBtn.textContent = 'Comment';

    const closeComposer = () => {
      view.dispatch({ effects: setDraftCommentRangeEffect.of(null) });
    };

    const submitComment = async () => {
      const text = textarea.value.trim();
      if (!text) return;
      postBtn.disabled = true;
      cancelBtn.disabled = true;
      textarea.disabled = true;
      postBtn.textContent = 'Posting...';
      errorBox.style.display = 'none';

      try {
        await this.callbacks.onCreateComment(
          endLine,
          this.side,
          text,
          isMultiLine ? startLine : undefined
        );
        closeComposer();
      } catch (err) {
        errorBox.textContent = err instanceof Error ? err.message : String(err);
        errorBox.style.display = 'block';
        postBtn.disabled = false;
        cancelBtn.disabled = false;
        textarea.disabled = false;
        postBtn.textContent = 'Comment';
      }
    };

    cancelBtn.addEventListener('click', closeComposer);
    postBtn.addEventListener('click', () => {
      void submitComment();
    });

    textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void submitComment();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeComposer();
      }
    });

    actions.append(cancelBtn, postBtn);
    footerRow.append(hint, actions);
    bodyWrap.append(textarea, errorBox, footerRow);
    wrapper.append(header, bodyWrap);

    requestAnimationFrame(() => textarea.focus());
    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class AddCommentGutterMarker extends GutterMarker {
  constructor(
    private readonly lineNumber: number,
    private readonly visible: boolean,
    private readonly multiLineHint?: string
  ) {
    super();
  }

  eq(other: AddCommentGutterMarker): boolean {
    return (
      this.lineNumber === other.lineNumber &&
      this.visible === other.visible &&
      this.multiLineHint === other.multiLineHint
    );
  }

  toDOM(): HTMLElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cm-ado-add-comment-btn ${this.visible ? 'is-visible' : ''}`;
    btn.textContent = '+';
    btn.title =
      this.multiLineHint ??
      `Add comment on line ${this.lineNumber} (drag or select multiple lines for a range)`;
    btn.setAttribute('aria-label', btn.title);
    return btn;
  }
}

function getLineNumberFromClientY(view: EditorView, clientY: number): number | null {
  const rect = view.contentDOM.getBoundingClientRect();
  if (rect.width <= 0) return null;
  const pos = view.posAtCoords({ x: rect.left + 4, y: clientY });
  if (pos === null) return null;
  return view.state.doc.lineAt(pos).number;
}

/**
 * Adds a GitHub/ADO-style blue `+` button shown when hovering anywhere on a code line,
 * plus multi-line comment range support (selecting multiple lines then clicking `+`,
 * dragging `+` vertically across lines, or Shift+clicking `+`).
 */
export function createCommentGutterAndComposerExtension(
  side: 'left' | 'right',
  callbacks: InlineCommentCallbacks
): Extension {
  const draftRangeField = StateField.define<DraftCommentRange | null>({
    create: () => null,
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setDraftCommentRangeEffect)) {
          return effect.value;
        }
      }
      return value;
    },
  });

  const hoveredLineField = StateField.define<number | null>({
    create: () => null,
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setHoveredLineEffect)) {
          return effect.value;
        }
      }
      return value;
    },
  });

  const targetLineDecorations = EditorView.decorations.compute(
    ['doc', draftRangeField],
    (state) => {
      const range = state.field(draftRangeField);
      if (!range) return Decoration.none;
      const start = Math.max(1, Math.min(range.startLine, state.doc.lines));
      const end = Math.max(start, Math.min(range.endLine, state.doc.lines));
      const builder = new RangeSetBuilder<Decoration>();
      for (let ln = start; ln <= end; ln++) {
        const lineInfo = state.doc.line(ln);
        builder.add(
          lineInfo.from,
          lineInfo.from,
          Decoration.line({ class: 'cm-ado-comment-target-line' })
        );
      }
      return builder.finish();
    }
  );

  const composerDecorations = EditorView.decorations.compute(
    ['doc', draftRangeField],
    (state) => {
      const range = state.field(draftRangeField);
      if (!range || range.endLine < 1 || range.endLine > state.doc.lines) {
        return Decoration.none;
      }
      const lineInfo = state.doc.line(range.endLine);
      const builder = new RangeSetBuilder<Decoration>();
      builder.add(
        lineInfo.to,
        lineInfo.to,
        Decoration.widget({
          widget: new NewCommentComposerWidget(range, side, callbacks),
          block: true,
          side: 2,
        })
      );
      return builder.finish();
    }
  );

  const hoverTracker = EditorView.domEventHandlers({
    mousemove(event, view) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.cm-ado-thread-widget')) {
        if (view.state.field(hoveredLineField) !== null) {
          view.dispatch({ effects: setHoveredLineEffect.of(null) });
        }
        return false;
      }
      const lineNo = getLineNumberFromClientY(view, event.clientY);
      if (lineNo !== view.state.field(hoveredLineField)) {
        view.dispatch({ effects: setHoveredLineEffect.of(lineNo) });
      }
      return false;
    },
    mouseleave(_event, view) {
      if (view.state.field(hoveredLineField) !== null) {
        view.dispatch({ effects: setHoveredLineEffect.of(null) });
      }
      return false;
    },
  });

  const commentGutter = gutter({
    class: 'cm-ado-comment-gutter',
    lineMarker(view, line) {
      const lineNo = view.state.doc.lineAt(line.from).number;
      const hoveredLine = view.state.field(hoveredLineField);
      const draftRange = view.state.field(draftRangeField);
      const selRange = getSelectedLineRange(view.state);
      const isMultiSel = Boolean(selRange && selRange.endLine > selRange.startLine);
      const inMultiSel = Boolean(
        isMultiSel && selRange && lineNo >= selRange.startLine && lineNo <= selRange.endLine
      );

      const visible =
        lineNo === hoveredLine ||
        Boolean(draftRange && lineNo === draftRange.endLine) ||
        Boolean(isMultiSel && selRange && lineNo === selRange.endLine);

      const multiLineHint =
        inMultiSel && selRange
          ? `Add comment on lines ${selRange.startLine}–${selRange.endLine}`
          : undefined;

      return new AddCommentGutterMarker(lineNo, visible, multiLineHint);
    },
    lineMarkerChange(update) {
      if (update.selectionSet) return true;
      for (const tr of update.transactions) {
        for (const effect of tr.effects) {
          if (effect.is(setHoveredLineEffect) || effect.is(setDraftCommentRangeEffect)) {
            return true;
          }
        }
      }
      return false;
    },
    domEventHandlers: {
      mousedown(view, line, event) {
        if (!(event instanceof MouseEvent) || event.button !== 0) return false;
        // Prevent clearing the user's multi-line text selection in the editor
        event.preventDefault();

        const clickedLine = view.state.doc.lineAt(line.from).number;
        const selectedRange = getSelectedLineRange(view.state);
        const existingDraft = view.state.field(draftRangeField);

        const resolved = resolveCommentLineRange(
          clickedLine,
          selectedRange,
          existingDraft,
          event.shiftKey
        );

        // Toggle off if clicking the same single-line `+` without Shift or multi-selection
        if (
          !event.shiftKey &&
          resolved.startLine === resolved.endLine &&
          existingDraft &&
          existingDraft.startLine === clickedLine &&
          existingDraft.endLine === clickedLine
        ) {
          view.dispatch({ effects: setDraftCommentRangeEffect.of(null) });
          return true;
        }

        view.dispatch({ effects: setDraftCommentRangeEffect.of(resolved) });

        // If starting a single-line click (not extending via Shift or text selection),
        // also support dragging the `+` button vertically to select a multi-line range
        if (!event.shiftKey && resolved.startLine === resolved.endLine) {
          const anchorLine = clickedLine;
          const onMove = (moveEvent: MouseEvent) => {
            const dragLine = getLineNumberFromClientY(view, moveEvent.clientY);
            if (dragLine === null) return;
            const nextRange: DraftCommentRange = {
              startLine: Math.min(anchorLine, dragLine),
              endLine: Math.max(anchorLine, dragLine),
            };
            const cur = view.state.field(draftRangeField);
            if (!cur || cur.startLine !== nextRange.startLine || cur.endLine !== nextRange.endLine) {
              view.dispatch({ effects: setDraftCommentRangeEffect.of(nextRange) });
            }
          };
          const onUp = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
          };
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        }

        return true;
      },
    },
  });

  return [
    draftRangeField,
    hoveredLineField,
    targetLineDecorations,
    composerDecorations,
    hoverTracker,
    commentGutter,
  ];
}

/**
 * Builds a CodeMirror 6 extension that anchors interactive inline review threads directly
 * beneath their target line numbers as auto-sizing block widget decorations.
 */
export function createInlineThreadsExtension(
  threads: ReviewThread[],
  docLineCount: number,
  showResolved: boolean,
  callbacks: InlineCommentCallbacks
): { extension: Extension; unanchoredThreads: ReviewThread[] } {
  const anchored: Array<{ line: number; thread: ReviewThread }> = [];
  const unanchoredThreads: ReviewThread[] = [];

  for (const thread of threads) {
    if (!showResolved && thread.isResolved) {
      continue;
    }
    if (thread.line !== null && thread.line >= 1 && thread.line <= docLineCount) {
      anchored.push({ line: thread.line, thread });
    } else {
      unanchoredThreads.push(thread);
    }
  }

  if (anchored.length === 0) {
    return { extension: [], unanchoredThreads };
  }

  anchored.sort((a, b) => a.line - b.line);

  const extension = EditorView.decorations.compute(['doc'], (state) => {
    const builder = new RangeSetBuilder<Decoration>();
    for (const item of anchored) {
      if (item.line > state.doc.lines) continue;
      const lineInfo = state.doc.line(item.line);
      builder.add(
        lineInfo.to,
        lineInfo.to,
        Decoration.widget({
          widget: new ReviewThreadWidget(item.thread, callbacks),
          block: true,
          side: 1,
        })
      );
    }
    const set: DecorationSet = builder.finish();
    return set;
  });

  return { extension, unanchoredThreads };
}
