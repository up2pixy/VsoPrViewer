import { describe, expect, it } from 'vitest';
import type { DiffFile } from '../src/types/pr';
import {
  buildFileTree,
  collectAllFolderPaths,
  flattenTreeFiles,
  getFilesUnderFolder,
} from '../src/content/treeUtils';

function makeFile(path: string): DiffFile {
  return {
    path,
    status: 'modified',
    additions: 1,
    deletions: 0,
    isBinary: false,
    hunks: [],
  };
}

describe('buildFileTree', () => {
  it('compacts single-child folder chains and sorts folders before files', () => {
    const files = [
      makeFile('README.md'),
      makeFile('src/content/components/FileTree.tsx'),
      makeFile('src/content/components/DiffViewer.tsx'),
      makeFile('package.json'),
    ];

    const tree = buildFileTree(files);
    expect(tree).toHaveLength(3);

    // Compacted folder comes first
    expect(tree[0].kind).toBe('folder');
    if (tree[0].kind === 'folder') {
      expect(tree[0].name).toBe('src/content/components');
      expect(tree[0].fullPath).toBe('src/content/components');
      expect(tree[0].fileCount).toBe(2);
      expect(tree[0].children.map((c) => c.name)).toEqual([
        'DiffViewer.tsx',
        'FileTree.tsx',
      ]);
    }

    // Root files sorted alphabetically
    expect(tree[1]).toMatchObject({ kind: 'file', name: 'package.json' });
    expect(tree[2]).toMatchObject({ kind: 'file', name: 'README.md' });

    expect(collectAllFolderPaths(tree)).toEqual(['src/content/components']);
    expect(flattenTreeFiles(tree).map((f) => f.path)).toEqual([
      'src/content/components/DiffViewer.tsx',
      'src/content/components/FileTree.tsx',
      'package.json',
      'README.md',
    ]);
  });

  it('keeps branching folders separate without over-compacting', () => {
    const files = [
      makeFile('src/adapter/url.ts'),
      makeFile('src/content/App.tsx'),
    ];
    const tree = buildFileTree(files);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ kind: 'folder', name: 'src', fileCount: 2 });
    if (tree[0].kind === 'folder') {
      expect(tree[0].children.map((c) => c.name)).toEqual(['adapter', 'content']);
    }
  });

  it('returns all files under a selected folder path (or root) in tree order', () => {
    const files = [
      makeFile('README.md'),
      makeFile('src/adapter/url.ts'),
      makeFile('src/content/components/FileTree.tsx'),
      makeFile('src/content/App.tsx'),
    ];
    const tree = buildFileTree(files);

    expect(getFilesUnderFolder(tree, '').map((f) => f.path)).toEqual([
      'src/adapter/url.ts',
      'src/content/components/FileTree.tsx',
      'src/content/App.tsx',
      'README.md',
    ]);
    expect(getFilesUnderFolder(tree, 'src/content').map((f) => f.path)).toEqual([
      'src/content/components/FileTree.tsx',
      'src/content/App.tsx',
    ]);
    expect(getFilesUnderFolder(tree, 'src/adapter').map((f) => f.path)).toEqual([
      'src/adapter/url.ts',
    ]);
  });
});
