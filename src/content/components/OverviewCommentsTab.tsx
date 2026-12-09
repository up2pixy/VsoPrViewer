import React, { useMemo, useState } from 'react';
import type { PrSnapshot, ReviewThread } from '../../types/pr';

interface OverviewCommentsTabProps {
  snapshot: PrSnapshot;
  onJumpToFile: (filePath: string) => void;
  onReplyThread: (thread: ReviewThread, body: string) => Promise<void>;
  onToggleResolve: (thread: ReviewThread) => Promise<void>;
  onCreateGeneralComment: (body: string) => Promise<void>;
}

function formatTs(ts?: string): string {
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

const ThreadOverviewCard: React.FC<{
  thread: ReviewThread;
  onJumpToFile: (path: string) => void;
  onReplyThread: (thread: ReviewThread, body: string) => Promise<void>;
  onToggleResolve: (thread: ReviewThread) => Promise<void>;
}> = ({ thread, onJumpToFile, onReplyThread, onToggleResolve }) => {
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleReply = async () => {
    const trimmed = replyText.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await onReplyThread(thread, trimmed);
      setReplyText('');
      setReplyOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async () => {
    setBusy(true);
    setError(null);
    try {
      await onToggleResolve(thread);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`ado-thread-card ${thread.isResolved ? 'is-resolved' : ''}`}>
      <div className="ado-thread-header">
        <div className="ado-thread-header-left">
          <button
            type="button"
            className="ado-file-card-path-btn"
            onClick={() => onJumpToFile(thread.path)}
            title="Open this file in the Files tab"
          >
            {thread.path}
            {thread.line
              ? thread.startLine && thread.startLine < thread.line
                ? `:${thread.startLine}–${thread.line}`
                : `:${thread.line}`
              : ''}
          </button>
          {thread.isOutdated && (
            <span className="cm-ado-thread-status is-outdated">Outdated</span>
          )}
        </div>
        <div className="ado-thread-header-right">
          <span
            className={`cm-ado-thread-status ${
              thread.isResolved ? 'is-resolved' : 'is-active'
            }`}
          >
            {thread.isResolved ? 'Resolved' : 'Active'}
          </span>
          {thread.resolveForm && (
            <button
              type="button"
              className="ado-btn"
              disabled={busy}
              onClick={() => void handleResolve()}
            >
              {thread.isResolved ? 'Reopen' : 'Resolve'}
            </button>
          )}
        </div>
      </div>

      {thread.comments.map((comment) => (
        <div key={comment.id} className="ado-comment">
          <div className="ado-comment-meta">
            <strong>{comment.author}</strong>
            {comment.timestamp ? ` · ${formatTs(comment.timestamp)}` : ''}
          </div>
          <div className="ado-comment-body-text">{comment.body}</div>
        </div>
      ))}

      {error && <div className="cm-ado-composer-error">{error}</div>}

      {thread.replyForm && (
        <div className="ado-overview-reply-box">
          {!replyOpen ? (
            <button
              type="button"
              className="cm-ado-reply-trigger"
              onClick={() => setReplyOpen(true)}
            >
              Reply...
            </button>
          ) : (
            <div className="cm-ado-composer-box">
              <textarea
                className="cm-ado-composer-textarea"
                rows={3}
                placeholder="Write a reply... (Ctrl+Enter to submit)"
                value={replyText}
                disabled={busy}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handleReply();
                  } else if (e.key === 'Escape') {
                    setReplyOpen(false);
                  }
                }}
              />
              <div className="cm-ado-composer-actions">
                <button
                  type="button"
                  className="ado-btn"
                  disabled={busy}
                  onClick={() => setReplyOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="ado-btn ado-btn-primary"
                  disabled={busy || !replyText.trim()}
                  onClick={() => void handleReply()}
                >
                  {busy ? 'Posting...' : 'Reply'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const OverviewCommentsTab: React.FC<OverviewCommentsTabProps> = ({
  snapshot,
  onJumpToFile,
  onReplyThread,
  onToggleResolve,
  onCreateGeneralComment,
}) => {
  const [threadFilter, setThreadFilter] = useState<'all' | 'active' | 'resolved'>('all');
  const [newComment, setNewComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const visibleThreads = useMemo(() => {
    if (threadFilter === 'active') return snapshot.threads.filter((t) => !t.isResolved);
    if (threadFilter === 'resolved') return snapshot.threads.filter((t) => t.isResolved);
    return snapshot.threads;
  }, [snapshot.threads, threadFilter]);

  const activeThreadCount = snapshot.threads.filter((t) => !t.isResolved).length;

  const handleSubmitGeneral = async () => {
    const trimmed = newComment.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onCreateGeneralComment(trimmed);
      setNewComment('');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ado-overview-scroll">
      <div className="ado-overview-container">
        <section className="ado-overview-card">
          <div className="ado-overview-card-header">
            <h3>Description</h3>
            <span className="ado-overview-muted">Author: {snapshot.metadata.author}</span>
          </div>
          <div className="ado-overview-desc">
            {snapshot.metadata.descriptionText || <em>No description provided.</em>}
          </div>
        </section>

        <section className="ado-overview-card">
          <div className="ado-overview-card-header">
            <h3>
              Code Review Threads ({activeThreadCount} active / {snapshot.threads.length} total)
            </h3>
            <select
              className="ado-select"
              aria-label="Filter review threads"
              value={threadFilter}
              onChange={(e) =>
                setThreadFilter(e.target.value as 'all' | 'active' | 'resolved')
              }
            >
              <option value="all">All threads ({snapshot.threads.length})</option>
              <option value="active">Active ({activeThreadCount})</option>
              <option value="resolved">
                Resolved ({snapshot.threads.length - activeThreadCount})
              </option>
            </select>
          </div>

          {visibleThreads.length === 0 ? (
            <div className="ado-overview-empty">
              No matching review threads. Hover any line in the <strong>Files</strong> tab and
              click <strong>+</strong> to start an inline comment thread.
            </div>
          ) : (
            <div className="ado-overview-list">
              {visibleThreads.map((thread) => (
                <ThreadOverviewCard
                  key={thread.id}
                  thread={thread}
                  onJumpToFile={onJumpToFile}
                  onReplyThread={onReplyThread}
                  onToggleResolve={onToggleResolve}
                />
              ))}
            </div>
          )}
        </section>

        <section className="ado-overview-card">
          <div className="ado-overview-card-header">
            <h3>PR Conversation Comments ({snapshot.conversationComments.length})</h3>
          </div>

          {snapshot.conversationComments.length === 0 ? (
            <div className="ado-overview-empty">No general PR conversation comments yet.</div>
          ) : (
            <div className="ado-overview-list">
              {snapshot.conversationComments.map((comment) => (
                <div key={comment.id} className="ado-thread-card">
                  <div className="ado-thread-header">
                    <span>
                      <strong>{comment.author}</strong>
                      {comment.isReviewSummary ? ' (Review summary)' : ''}
                    </span>
                    <span className="ado-overview-muted">{formatTs(comment.timestamp)}</span>
                  </div>
                  <div className="ado-comment">
                    <div className="ado-comment-body-text">{comment.body}</div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="ado-general-composer">
            <h4>Leave a PR Comment</h4>
            <textarea
              className="cm-ado-composer-textarea"
              rows={4}
              placeholder="Write a general comment on this pull request... (Ctrl+Enter to submit)"
              value={newComment}
              disabled={submitting || !snapshot.generalCommentForm}
              onChange={(e) => setNewComment(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSubmitGeneral();
                }
              }}
            />
            {!snapshot.generalCommentForm && (
              <div className="ado-overview-muted">
                General PR comment form was not detected (PR may be locked or read-only).
              </div>
            )}
            {submitError && <div className="cm-ado-composer-error">{submitError}</div>}
            <div className="cm-ado-composer-actions">
              <button
                type="button"
                className="ado-btn ado-btn-primary"
                disabled={submitting || !newComment.trim() || !snapshot.generalCommentForm}
                onClick={() => void handleSubmitGeneral()}
              >
                {submitting ? 'Posting...' : 'Comment'}
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
