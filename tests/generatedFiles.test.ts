import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../src/content/App';
import { loadFileDiffContent, loadPrSnapshot } from '../src/adapter/githubSessionAdapter';
import type { PrSnapshot } from '../src/types/pr';

vi.mock('../src/adapter/githubSessionAdapter', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/adapter/githubSessionAdapter')>(),
  loadPrSnapshot: vi.fn(),
  loadFileDiffContent: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  {
    metadata: { isGenerated: true },
    message: 'Generated file. Diff hidden by default on GitHub.',
  },
  {
    metadata: { diffHiddenReason: 'Large diffs are not rendered by default.' },
    message: 'Large diffs are not rendered by default.',
  },
])('keeps suppressed diffs hidden in folder and single-file views ($message)', async ({ metadata, message }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const scrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  const snapshot: PrSnapshot = {
    context: {
      origin: 'https://github.com', owner: 'team', repo: 'app', prNumber: 12,
      url: 'https://github.com/team/app/pull/12',
    },
    metadata: {
      title: 'Test', state: 'open', author: 'alice', baseRef: 'main', headRef: 'head',
      descriptionText: '', source: 'dom',
    },
    files: [{
      path: 'dist/content.js', status: 'modified', additions: 1, deletions: 1,
      isBinary: false, ...metadata, hunks: [],
    }],
    threads: [], conversationComments: [], ssoRequired: false, diagnostics: [], loadedAt: '',
  };
  vi.mocked(loadPrSnapshot).mockResolvedValue(snapshot);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(React.createElement(App, { context: snapshot.context, onClose: vi.fn() }));
    });
    expect(host.querySelector('.ado-folder-file-card')?.textContent)
      .toContain(message);
    expect(loadFileDiffContent).not.toHaveBeenCalled();
    const fullFile = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Full file');
    if (!fullFile) throw new Error('Full file button not found');
    await act(async () => {
      fullFile.click();
    });
    expect(host.querySelector('.ado-editor-stage')?.textContent)
      .toContain(message);
    expect(host.querySelector('.cm-editor')).toBeNull();
    expect(loadFileDiffContent).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    if (scrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollTo);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  }
});
