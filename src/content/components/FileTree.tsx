import React from 'react';
import type { DiffFile } from '../../types/pr';
import {
  collectAllFolderPaths,
  type FileTreeNode,
} from '../treeUtils';

export type TreeSelection =
  | { kind: 'file'; path: string }
  | { kind: 'folder'; path: string };

interface FileTreeProps {
  rootLabel: string;
  tree: FileTreeNode[];
  totalFileCount: number;
  selection: TreeSelection | null;
  filterText: string;
  onFilterChange: (value: string) => void;
  collapsedFolders: Set<string>;
  onToggleFolder: (folderPath: string) => void;
  onSetCollapsedFolders: (folders: Set<string>) => void;
  viewedFiles: Set<string>;
  onToggleViewed: (filePath: string) => void;
  threadCountsByPath: Map<string, { active: number; total: number }>;
  onSelectFile: (filePath: string) => void;
  onSelectFolder: (folderPath: string) => void;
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

export const FileTree: React.FC<FileTreeProps> = ({
  rootLabel,
  tree,
  totalFileCount,
  selection,
  filterText,
  onFilterChange,
  collapsedFolders,
  onToggleFolder,
  onSetCollapsedFolders,
  viewedFiles,
  onToggleViewed,
  threadCountsByPath,
  onSelectFile,
  onSelectFolder,
}) => {
  const viewedCount = viewedFiles.size;
  const viewedPct = totalFileCount > 0 ? Math.round((viewedCount / totalFileCount) * 100) : 0;

  const handleExpandAll = () => onSetCollapsedFolders(new Set());
  const handleCollapseAll = () => onSetCollapsedFolders(new Set(collectAllFolderPaths(tree)));

  const isRootSelected = selection?.kind === 'folder' && selection.path === '';

  const renderNodes = (nodes: FileTreeNode[], depth: number): React.ReactNode => {
    return nodes.map((node) => {
      const paddingLeft = 10 + depth * 14;

      if (node.kind === 'folder') {
        const isCollapsed = filterText.trim() === '' && collapsedFolders.has(node.fullPath);
        const isFolderSelected =
          selection?.kind === 'folder' && selection.path === node.fullPath;

        return (
          <div key={`folder:${node.fullPath}`}>
            <div
              className={`ado-folder-row ${
                isFolderSelected ? 'ado-folder-row-selected' : ''
              }`}
              style={{ paddingLeft }}
              title={`${node.fullPath} — click to view all ${node.fileCount} file(s) in collapsed diff`}
              onClick={() => onSelectFolder(node.fullPath)}
            >
              <button
                type="button"
                className="ado-folder-chevron-btn"
                title={isCollapsed ? 'Expand folder' : 'Collapse folder'}
                aria-label={isCollapsed ? `Expand ${node.name}` : `Collapse ${node.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFolder(node.fullPath);
                }}
              >
                {isCollapsed ? '▸' : '▾'}
              </button>
              <span className="ado-folder-name">{node.name}</span>
              <span className="ado-folder-count">{node.fileCount}</span>
            </div>
            {!isCollapsed && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      const { file } = node;
      const isSelected = selection?.kind === 'file' && selection.path === file.path;
      const isViewed = viewedFiles.has(file.path);
      const threadInfo = threadCountsByPath.get(file.path);

      return (
        <div
          key={`file:${file.path}`}
          className={`ado-file-row ${isSelected ? 'ado-file-row-selected' : ''} ${
            isViewed ? 'ado-file-row-viewed' : ''
          }`}
          style={{ paddingLeft: paddingLeft + 6 }}
          title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          onClick={() => onSelectFile(file.path)}
        >
          <input
            type="checkbox"
            className="ado-viewed-checkbox"
            checked={isViewed}
            title={isViewed ? 'Marked as viewed (local)' : 'Mark as viewed (local)'}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onToggleViewed(file.path)}
          />
          <span className="ado-file-name">{node.name}</span>
          <span className="ado-file-meta">
            {threadInfo && threadInfo.total > 0 && (
              <span
                className={`ado-thread-pill ${
                  threadInfo.active === 0 ? 'ado-thread-pill-resolved' : ''
                }`}
                title={`${threadInfo.active} active / ${threadInfo.total} total thread(s)`}
              >
                {threadInfo.active > 0 ? threadInfo.active : `✓${threadInfo.total}`}
              </span>
            )}
            {file.additions > 0 && <span className="ado-stat-add">+{file.additions}</span>}
            {file.deletions > 0 && <span className="ado-stat-del">-{file.deletions}</span>}
            <span className={`ado-status-tag ado-status-${file.status}`}>
              {statusLetter(file.status)}
            </span>
          </span>
        </div>
      );
    });
  };

  return (
    <div className="ado-filetree">
      <div className="ado-sidebar-search">
        <div className="ado-search-input-wrap">
          <input
            className="ado-input"
            type="text"
            placeholder="Filter files by path..."
            value={filterText}
            onChange={(e) => onFilterChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && filterText) {
                e.preventDefault();
                onFilterChange('');
              }
            }}
          />
          {filterText && (
            <button
              type="button"
              className="ado-search-clear-btn"
              title="Clear filter"
              aria-label="Clear file filter"
              onClick={() => onFilterChange('')}
            >
              ×
            </button>
          )}
        </div>
        <div className="ado-tree-actions">
          <span className="ado-viewed-summary">
            Viewed {viewedCount}/{totalFileCount} ({viewedPct}%)
          </span>
          <div className="ado-tree-action-btns">
            <button
              type="button"
              className="ado-link-btn"
              onClick={handleExpandAll}
              title="Expand all folders"
            >
              Expand
            </button>
            <button
              type="button"
              className="ado-link-btn"
              onClick={handleCollapseAll}
              title="Collapse all folders"
            >
              Collapse
            </button>
          </div>
        </div>
        <div className="ado-progress-track" aria-hidden="true">
          <div className="ado-progress-fill" style={{ width: `${viewedPct}%` }} />
        </div>
      </div>
      <div className="ado-file-list">
        {tree.length === 0 ? (
          <div className="ado-empty">No matching files.</div>
        ) : (
          <>
            <div
              className={`ado-folder-row ado-root-folder-row ${
                isRootSelected ? 'ado-folder-row-selected' : ''
              }`}
              title={`View all ${totalFileCount} changed file(s) in collapsed diff`}
              onClick={() => onSelectFolder('')}
            >
              <span className="ado-folder-name">{rootLabel}</span>
              <span className="ado-folder-count">{totalFileCount}</span>
            </div>
            {renderNodes(tree, 1)}
          </>
        )}
      </div>
    </div>
  );
};
