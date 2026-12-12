export interface PrContext {
  origin: string;
  owner: string;
  repo: string;
  prNumber: number;
  url: string;
}

export type PrState = 'open' | 'closed' | 'merged' | 'draft' | 'unknown';

export interface PrMetadata {
  title: string;
  state: PrState;
  author: string;
  baseRef: string;
  headRef: string;
  baseSha?: string;
  headSha?: string;
  descriptionText: string;
  csrfToken?: string;
  source: 'dom' | 'fetched-html';
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export type DiffLineType = 'context' | 'addition' | 'deletion' | 'meta';

export interface DiffLine {
  type: DiffLineType;
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  isBinary: boolean;
  isGenerated?: boolean;
  diffHiddenReason?: string;
  hunks: DiffHunk[];
}

export interface FormActionData {
  action: string;
  method: string;
  fields: Record<string, string>;
}

export interface ReviewComment {
  id: string;
  author: string;
  body: string;
  timestamp?: string;
}

export interface ReviewThread {
  id: string;
  path: string;
  line: number | null;
  startLine?: number;
  side?: 'left' | 'right';
  isResolved: boolean;
  isOutdated?: boolean;
  comments: ReviewComment[];
  replyForm?: FormActionData;
  resolveForm?: FormActionData;
}

export interface ConversationComment {
  id: string;
  author: string;
  body: string;
  timestamp?: string;
  isReviewSummary?: boolean;
}

export interface FileDiffContent {
  original: string;
  modified: string;
  source: 'raw-blobs' | 'diff-hunks';
  warning?: string;
}

export interface DiagnosticCheck {
  name: string;
  status: 'ok' | 'warning' | 'error';
  detail: string;
  durationMs?: number;
}

export interface PrSnapshot {
  context: PrContext;
  metadata: PrMetadata;
  files: DiffFile[];
  threads: ReviewThread[];
  conversationComments: ConversationComment[];
  generalCommentForm?: FormActionData;
  inlineCommentForm?: FormActionData;
  ssoRequired: boolean;
  ssoMessage?: string;
  diagnostics: DiagnosticCheck[];
  loadedAt: string;
}

export interface RawFileResult {
  content: string;
  url: string;
  bytes: number;
  durationMs: number;
}
