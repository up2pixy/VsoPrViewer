import { type Extension, RangeSetBuilder } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import type { ReviewThread } from '../../types/pr';

class ReviewThreadWidget extends WidgetType {
  constructor(private readonly thread: ReviewThread) {
    super();
  }

  eq(other: ReviewThreadWidget): boolean {
    return (
      this.thread.id === other.thread.id &&
      this.thread.isResolved === other.thread.isResolved &&
      this.thread.comments.length === other.thread.comments.length
    );
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = `cm-ado-thread-widget ${
      this.thread.isResolved ? 'cm-ado-thread-resolved' : 'cm-ado-thread-active'
    }`;

    const header = document.createElement('div');
    header.className = 'cm-ado-thread-header';

    const title = document.createElement('span');
    title.textContent = this.thread.line
      ? `Review thread · Line ${this.thread.line}`
      : 'Review thread';

    const badge = document.createElement('span');
    badge.className = `cm-ado-thread-status ${
      this.thread.isResolved ? 'is-resolved' : 'is-active'
    }`;
    badge.textContent = this.thread.isResolved ? 'Resolved' : 'Active';

    header.append(title, badge);
    wrapper.appendChild(header);

    for (const comment of this.thread.comments) {
      const item = document.createElement('div');
      item.className = 'cm-ado-thread-comment';

      const meta = document.createElement('div');
      meta.className = 'cm-ado-thread-meta';

      const author = document.createElement('strong');
      author.textContent = comment.author;
      meta.appendChild(author);

      if (comment.timestamp) {
        const ts = document.createElement('span');
        ts.textContent = ` · ${comment.timestamp}`;
        meta.appendChild(ts);
      }

      const body = document.createElement('div');
      body.className = 'cm-ado-thread-body';
      body.textContent = comment.body;

      item.append(meta, body);
      wrapper.appendChild(item);
    }

    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Builds a CodeMirror 6 extension that anchors inline review threads directly beneath
 * their target line numbers as auto-sizing block widget decorations.
 */
export function createInlineThreadsExtension(
  threads: ReviewThread[],
  docLineCount: number,
  showResolved: boolean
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

  // RangeSetBuilder requires decorations sorted by document position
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
          widget: new ReviewThreadWidget(item.thread),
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
