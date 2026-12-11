import type { DiffFile, DiffHunk, DiffLine, FileStatus } from '../types/pr';

const HUNK_HEADER_REGEX = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function unquoteGitPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\t/g, '\t');
  }
  return trimmed;
}

function stripDiffPrefix(rawPath: string): string {
  const unquoted = unquoteGitPath(rawPath);
  if (unquoted.startsWith('a/') || unquoted.startsWith('b/')) {
    return unquoted.slice(2);
  }
  return unquoted;
}

function parseDiffGitHeader(line: string): { aPath: string; bPath: string } | null {
  const rest = line.slice('diff --git '.length);
  if (!rest) return null;

  // Handle quoted paths like: "a/foo bar" "b/foo bar"
  if (rest.startsWith('"')) {
    const quotedMatch = /^"((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"$/.exec(rest);
    if (quotedMatch) {
      return {
        aPath: stripDiffPrefix(`"${quotedMatch[1]}"`),
        bPath: stripDiffPrefix(`"${quotedMatch[2]}"`),
      };
    }
  }

  // Standard unquoted: a/path b/path (split on " b/")
  const splitIdx = rest.indexOf(' b/');
  if (splitIdx !== -1) {
    return {
      aPath: stripDiffPrefix(rest.slice(0, splitIdx)),
      bPath: stripDiffPrefix(rest.slice(splitIdx + 1)),
    };
  }

  const parts = rest.split(' ');
  if (parts.length >= 2) {
    return {
      aPath: stripDiffPrefix(parts[0]),
      bPath: stripDiffPrefix(parts[1]),
    };
  }
  return null;
}

/**
 * Parses a git unified diff (as returned by GitHub's /pull/{id}.diff endpoint)
 * into structured DiffFile entries with line-numbered hunks.
 */
export function parseUnifiedDiff(diffText: string): DiffFile[] {
  if (!diffText || !diffText.trim()) {
    return [];
  }

  const lines = diffText.replace(/\r\n/g, '\n').split('\n');
  const files: DiffFile[] = [];

  let currentFile: DiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let renameFrom: string | undefined;
  let renameTo: string | undefined;
  let sawNewFileMode = false;
  let sawDeletedFileMode = false;

  const finalizeCurrentFile = () => {
    if (!currentFile) return;

    let status: FileStatus = 'modified';
    if (sawNewFileMode) {
      status = 'added';
    } else if (sawDeletedFileMode) {
      status = 'deleted';
    } else if (renameFrom && renameTo && renameFrom !== renameTo) {
      status = 'renamed';
      currentFile.oldPath = renameFrom;
      currentFile.path = renameTo;
    }

    currentFile.status = status;
    files.push(currentFile);

    currentFile = null;
    currentHunk = null;
    renameFrom = undefined;
    renameTo = undefined;
    sawNewFileMode = false;
    sawDeletedFileMode = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('diff --git ')) {
      finalizeCurrentFile();
      const parsedHeader = parseDiffGitHeader(line);
      currentFile = {
        path: parsedHeader?.bPath ?? 'unknown',
        oldPath: parsedHeader && parsedHeader.aPath !== parsedHeader.bPath ? parsedHeader.aPath : undefined,
        status: 'modified',
        additions: 0,
        deletions: 0,
        isBinary: false,
        hunks: [],
      };
      continue;
    }

    if (!currentFile) {
      continue;
    }

    if (!currentHunk) {
      if (line.startsWith('new file mode ')) {
        sawNewFileMode = true;
        continue;
      }
      if (line.startsWith('deleted file mode ')) {
        sawDeletedFileMode = true;
        continue;
      }
      if (line.startsWith('rename from ')) {
        renameFrom = unquoteGitPath(line.slice('rename from '.length));
        continue;
      }
      if (line.startsWith('rename to ')) {
        renameTo = unquoteGitPath(line.slice('rename to '.length));
        continue;
      }
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
        currentFile.isBinary = true;
        continue;
      }
      if (line.startsWith('--- ')) {
        const pathPart = line.slice(4).trim();
        if (pathPart === '/dev/null') {
          sawNewFileMode = true;
        } else if (!currentFile.oldPath) {
          const cleaned = stripDiffPrefix(pathPart);
          if (cleaned !== currentFile.path) {
            currentFile.oldPath = cleaned;
          }
        }
        continue;
      }
      if (line.startsWith('+++ ')) {
        const pathPart = line.slice(4).trim();
        if (pathPart === '/dev/null') {
          sawDeletedFileMode = true;
        } else {
          currentFile.path = stripDiffPrefix(pathPart);
        }
        continue;
      }
    }

    const hunkMatch = HUNK_HEADER_REGEX.exec(line);
    if (hunkMatch) {
      const oldStart = Number.parseInt(hunkMatch[1], 10);
      const oldCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3], 10);
      const newCount = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;

      currentHunk = {
        header: line,
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: [],
      };
      currentFile.hunks.push(currentHunk);
      oldLine = oldStart;
      newLine = newStart;
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith('+') && !line.startsWith('+++')) {
      const diffLine: DiffLine = {
        type: 'addition',
        content: line.slice(1),
        oldLineNumber: null,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      currentFile.additions += 1;
      newLine += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      const diffLine: DiffLine = {
        type: 'deletion',
        content: line.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: null,
      };
      currentHunk.lines.push(diffLine);
      currentFile.deletions += 1;
      oldLine += 1;
    } else if (line.startsWith(' ')) {
      const diffLine: DiffLine = {
        type: 'context',
        content: line.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      oldLine += 1;
      newLine += 1;
    } else if (line.startsWith('\\ No newline at end of file')) {
      currentHunk.lines.push({
        type: 'meta',
        content: line,
        oldLineNumber: null,
        newLineNumber: null,
      });
    }
  }

  finalizeCurrentFile();
  return files;
}

/**
 * Reconstructs synthetic original and modified file strings from a DiffFile's unified hunks.
 * Used as a graceful fallback when raw file blobs cannot be fetched via session cookies.
 */
export function reconstructDiffSides(file: DiffFile): { original: string; modified: string } {
  if (file.hunks.length === 0) {
    return { original: '', modified: '' };
  }

  const originalLines: string[] = [];
  const modifiedLines: string[] = [];

  file.hunks.forEach((hunk, idx) => {
    if (idx > 0) {
      const separator = `... ${hunk.header} ...`;
      originalLines.push(separator);
      modifiedLines.push(separator);
    }

    for (const line of hunk.lines) {
      if (line.type === 'context') {
        originalLines.push(line.content);
        modifiedLines.push(line.content);
      } else if (line.type === 'deletion') {
        originalLines.push(line.content);
      } else if (line.type === 'addition') {
        modifiedLines.push(line.content);
      }
    }
  });

  return {
    original: originalLines.join('\n'),
    modified: modifiedLines.join('\n'),
  };
}

/**
 * Computes GitHub's 1-based unified diff position for a given file line & side.
 * Returns null if the line is outside all diff hunks.
 */
export function computeDiffPosition(
  file: DiffFile,
  line: number,
  side: 'left' | 'right'
): number | null {
  let position = 0;

  for (let hIdx = 0; hIdx < file.hunks.length; hIdx++) {
    if (hIdx > 0) {
      // Subsequent @@ hunk headers count as 1 position line in GitHub diffs
      position += 1;
    }
    const hunk = file.hunks[hIdx];
    for (const diffLine of hunk.lines) {
      if (diffLine.type === 'meta') {
        position += 1;
        continue;
      }
      position += 1;
      if (side === 'right' && diffLine.newLineNumber === line) {
        return position;
      }
      if (side === 'left' && diffLine.oldLineNumber === line) {
        return position;
      }
    }
  }

  return null;
}
