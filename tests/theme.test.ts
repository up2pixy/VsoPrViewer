import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState, Text } from '@codemirror/state';
import { EditorView, highlightSpecialChars, lineNumbers } from '@codemirror/view';
import { Chunk, MergeView, unifiedMergeView } from '@codemirror/merge';
import { javascript } from '@codemirror/lang-javascript';
import { detectGitHubTheme, resolveTheme } from '../src/content/theme';
import {
  createAdoDiffThemeExtensions,
  isWholeLineCoveredByChanges,
  shouldSuppressTextHighlight,
} from '../src/content/codemirror/adoTheme';
import {
  createCommentGutterAndComposerExtension,
  createInlineThreadsExtension,
} from '../src/content/codemirror/threadWidgets';

describe('detectGitHubTheme', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('respects explicit data-color-mode="dark" and "light" on GitHub html element', () => {
    const darkDoc = new DOMParser().parseFromString('<html data-color-mode="dark"></html>', 'text/html');
    expect(detectGitHubTheme(darkDoc)).toBe('dark');

    const lightDoc = new DOMParser().parseFromString('<html data-color-mode="light"></html>', 'text/html');
    expect(detectGitHubTheme(lightDoc)).toBe('light');
  });

  it('resolves data-color-mode="auto" using prefers-color-scheme and GitHub data-*-theme attributes', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    );

    const autoDarkDoc = new DOMParser().parseFromString(
      '<html data-color-mode="auto" data-light-theme="light" data-dark-theme="dark_dimmed"></html>',
      'text/html'
    );
    expect(detectGitHubTheme(autoDarkDoc)).toBe('dark');

    const autoLightOverrideDoc = new DOMParser().parseFromString(
      '<html data-color-mode="auto" data-light-theme="light" data-dark-theme="light_high_contrast"></html>',
      'text/html'
    );
    expect(detectGitHubTheme(autoLightOverrideDoc)).toBe('light');
  });

  it('allows explicit light/dark preference to override GitHub auto theme', () => {
    expect(resolveTheme('auto', 'dark')).toBe('dark');
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('dark', 'light')).toBe('dark');
  });
});

describe('isWholeLineCoveredByChanges', () => {
  it('returns true for pure whole-line additions/deletions and false for partial inline edits', () => {
    const docA = Text.of(['const a = 1;', 'const b = 2;']);
    const docB = Text.of(['const a = 1;', 'const b = 99;', 'const c = 3;']);
    const chunks = Chunk.build(docA, docB);
    expect(chunks).toHaveLength(1);

    const chunk = chunks[0];
    // Line 2 in docB ("const b = 99;") is only partially edited ("2" -> "99")
    const line2B = docB.line(2);
    expect(isWholeLineCoveredByChanges(line2B.from, line2B.to, chunk, false)).toBe(false);

    // Line 3 in docB ("const c = 3;") is a brand new added line -> whole-line change
    const line3B = docB.line(3);
    expect(isWholeLineCoveredByChanges(line3B.from, line3B.to, chunk, false)).toBe(true);

    // Pure insertion chunk
    const pureAddA = Text.of(['line 1']);
    const pureAddB = Text.of(['line 1', 'brand new line']);
    const pureChunks = Chunk.build(pureAddA, pureAddB);
    expect(pureChunks).toHaveLength(1);
    const addedLine = pureAddB.line(2);
    expect(isWholeLineCoveredByChanges(addedLine.from, addedLine.to, pureChunks[0], false)).toBe(
      true
    );
  });

  it('suppresses text highlight on multi-line change blocks even when partially matched, but keeps it on 1-to-1 partial edits', () => {
    // 1-to-1 partial modification -> keep text highlight
    const singleA = Text.of(['const a = 1;', 'const b = 2;']);
    const singleB = Text.of(['const a = 1;', 'const b = 99;']);
    const [singleChunk] = Chunk.build(singleA, singleB);
    expect(
      shouldSuppressTextHighlight(
        singleB.line(2).from,
        singleB.line(2).to,
        singleChunk,
        false,
        singleA,
        singleB
      )
    ).toBe(false);

    // Multi-line change block (1 line -> 2 lines, partially matched) -> suppress text highlight on BOTH sides
    const multiA = Text.of(['const a = 1;', 'const b = 2;']);
    const multiB = Text.of(['const a = 1;', 'const b = 99;', 'const c = 3;']);
    const [multiChunk] = Chunk.build(multiA, multiB);
    expect(
      shouldSuppressTextHighlight(
        multiA.line(2).from,
        multiA.line(2).to,
        multiChunk,
        true,
        multiA,
        multiB
      )
    ).toBe(true);
    expect(
      shouldSuppressTextHighlight(
        multiB.line(2).from,
        multiB.line(2).to,
        multiChunk,
        false,
        multiA,
        multiB
      )
    ).toBe(true);
  });

  it('mounts full MergeView and unifiedMergeView extension stacks with zero plugin crashes', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = document.createElement('div');
    document.body.appendChild(host);

    const callbacks = {
      onCreateComment: vi.fn().mockResolvedValue(undefined),
      onReplyThread: vi.fn().mockResolvedValue(undefined),
      onToggleResolve: vi.fn().mockResolvedValue(undefined),
    };

    const docA = [
      'const a = 1;',
      'const b = 2;',
      'const c = 3;',
      'const d = 4;',
      'const e = 5;',
      'const f = 6;',
      'const g = 7;',
      'const h = 8;',
    ].join('\n');
    const docB = [
      'const a = 1;',
      'const b = 20;',
      'const c = 30;',
      'const d = 4;',
      'const e = 5;',
      'const f = 6;',
      'const g = 7;',
      'const h = 8;',
    ].join('\n');

    const baseExts = [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      lineNumbers(),
      highlightSpecialChars(),
      ...createAdoDiffThemeExtensions('dark'),
      javascript({ typescript: true }),
    ];

    const mergeView = new MergeView({
      parent: host,
      a: {
        doc: docA,
        extensions: [
          ...baseExts,
          createCommentGutterAndComposerExtension('left', callbacks),
          createInlineThreadsExtension([], 8, true, callbacks).extension,
        ],
      },
      b: {
        doc: docB,
        extensions: [
          ...baseExts,
          createCommentGutterAndComposerExtension('right', callbacks),
          createInlineThreadsExtension([], 8, true, callbacks).extension,
        ],
      },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 1, minSize: 2 },
    });

    const suppressedA = mergeView.a.dom.querySelectorAll('.cm-ado-whole-line-change');
    const suppressedB = mergeView.b.dom.querySelectorAll('.cm-ado-whole-line-change');
    expect(suppressedA.length).toBeGreaterThanOrEqual(2);
    expect(suppressedB.length).toBeGreaterThanOrEqual(2);
    mergeView.destroy();

    const inlineView = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: docB,
        extensions: [
          ...baseExts,
          createCommentGutterAndComposerExtension('right', callbacks),
          unifiedMergeView({
            original: docA,
            highlightChanges: true,
            gutter: true,
            mergeControls: false,
            collapseUnchanged: { margin: 1, minSize: 2 },
          }),
        ],
      }),
    });
    inlineView.destroy();
    host.remove();

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
