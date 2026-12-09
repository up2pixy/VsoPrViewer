import type { DiffFile } from '../types/pr';

export interface FileTreeFolderNode {
  kind: 'folder';
  name: string;
  fullPath: string;
  children: FileTreeNode[];
  fileCount: number;
}

export interface FileTreeFileNode {
  kind: 'file';
  name: string;
  fullPath: string;
  file: DiffFile;
}

export type FileTreeNode = FileTreeFolderNode | FileTreeFileNode;

interface MutableFolder {
  name: string;
  fullPath: string;
  folders: Map<string, MutableFolder>;
  files: FileTreeFileNode[];
}

function createMutableFolder(name: string, fullPath: string): MutableFolder {
  return {
    name,
    fullPath,
    folders: new Map(),
    files: [],
  };
}

function finalizeAndCompact(folder: MutableFolder): FileTreeFolderNode {
  const childFolders: FileTreeFolderNode[] = [];

  for (const sub of folder.folders.values()) {
    let finalized = finalizeAndCompact(sub);
    // Compact single-child folder chains (e.g., src -> adapter => src/adapter)
    while (finalized.children.length === 1 && finalized.children[0].kind === 'folder') {
      const onlyChild = finalized.children[0];
      finalized = {
        kind: 'folder',
        name: `${finalized.name}/${onlyChild.name}`,
        fullPath: onlyChild.fullPath,
        children: onlyChild.children,
        fileCount: onlyChild.fileCount,
      };
    }
    childFolders.push(finalized);
  }

  childFolders.sort((a, b) => a.name.localeCompare(b.name));
  const sortedFiles = [...folder.files].sort((a, b) => a.name.localeCompare(b.name));

  const children: FileTreeNode[] = [...childFolders, ...sortedFiles];
  const fileCount =
    sortedFiles.length + childFolders.reduce((sum, child) => sum + child.fileCount, 0);

  return {
    kind: 'folder',
    name: folder.name,
    fullPath: folder.fullPath,
    children,
    fileCount,
  };
}

/**
 * Builds a nested, folder-compacted, folder-first sorted tree from a flat list of DiffFiles.
 */
export function buildFileTree(files: DiffFile[]): FileTreeNode[] {
  const root = createMutableFolder('', '');

  for (const file of files) {
    const segments = file.path.split('/').filter(Boolean);
    if (segments.length === 0) continue;

    let current = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i];
      const pathSoFar = current.fullPath ? `${current.fullPath}/${segment}` : segment;
      let next = current.folders.get(segment);
      if (!next) {
        next = createMutableFolder(segment, pathSoFar);
        current.folders.set(segment, next);
      }
      current = next;
    }

    const fileName = segments[segments.length - 1];
    current.files.push({
      kind: 'file',
      name: fileName,
      fullPath: file.path,
      file,
    });
  }

  return finalizeAndCompact(root).children;
}

export function collectAllFolderPaths(nodes: FileTreeNode[]): string[] {
  const paths: string[] = [];
  const walk = (items: FileTreeNode[]) => {
    for (const node of items) {
      if (node.kind === 'folder') {
        paths.push(node.fullPath);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return paths;
}

export function flattenTreeFiles(nodes: FileTreeNode[]): DiffFile[] {
  const result: DiffFile[] = [];
  const walk = (items: FileTreeNode[]) => {
    for (const node of items) {
      if (node.kind === 'file') {
        result.push(node.file);
      } else {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return result;
}

/**
 * Returns all changed files under the given folder path in tree order.
 * Passing an empty string returns all files in the tree.
 */
export function getFilesUnderFolder(nodes: FileTreeNode[], folderPath: string): DiffFile[] {
  const all = flattenTreeFiles(nodes);
  if (!folderPath) {
    return all;
  }
  const prefix = `${folderPath}/`;
  return all.filter((file) => file.path.startsWith(prefix));
}
