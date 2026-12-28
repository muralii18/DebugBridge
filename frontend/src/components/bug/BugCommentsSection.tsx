import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  MessageSquare,
  Send,
  Trash2,
} from 'lucide-react';
import {
  ApiError,
  createBugCommentRequest,
  deleteBugCommentRequest,
  updateBugCommentRequest,
} from '../../services/api';
import { BugCommentItem } from '../../types/bug';
import { ProjectRole } from '../../types/project';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { GlassCard } from '../ui/GlassCard';

interface BugCommentsSectionProps {
  bugId: string;
  workspaceId: string;
  projectId: string;
  comments: BugCommentItem[];
  currentUserId?: string;
  effectiveRole: ProjectRole;
  onCommentsChanged: (nextComments: BugCommentItem[], refreshActivity?: boolean) => void;
}

export const BugCommentsSection: React.FC<BugCommentsSectionProps> = ({
  bugId,
  workspaceId,
  projectId,
  comments,
  currentUserId,
  effectiveRole,
  onCommentsChanged,
}) => {
  const [newBody, setNewBody] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [busyCommentId, setBusyCommentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canWrite = effectiveRole !== 'viewer';
  const isLead = effectiveRole === 'lead';

  const handleAddComment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canWrite) return;

    const trimmed = newBody.trim();
    if (!trimmed) {
      setError('Comment text cannot be empty.');
      return;
    }

    setError(null);
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await createBugCommentRequest(bugId, trimmed, workspaceId, projectId);
      onCommentsChanged([...comments, res.comment], true);
      setNewBody('');
      setFeedback('Comment posted.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to post comment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (commentId: string) => {
    if (!canWrite) return;
    const trimmed = editBody.trim();
    if (!trimmed) {
      setError('Comment text cannot be empty.');
      return;
    }

    setError(null);
    setFeedback(null);
    setBusyCommentId(commentId);
    try {
      const res = await updateBugCommentRequest(
        bugId,
        commentId,
        trimmed,
        workspaceId,
        projectId
      );
      onCommentsChanged(
        comments.map((c) => (c.id === commentId ? res.comment : c)),
        false
      );
      setEditingId(null);
      setFeedback('Comment updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to edit comment.');
    } finally {
      setBusyCommentId(null);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!canWrite) return;

    setError(null);
    setFeedback(null);
    setBusyCommentId(commentId);
    try {
      await deleteBugCommentRequest(bugId, commentId, workspaceId, projectId);
      onCommentsChanged(
        comments.filter((c) => c.id !== commentId),
        false
      );
      if (editingId === commentId) {
        setEditingId(null);
      }
      setFeedback('Comment deleted.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete comment.');
    } finally {
      setBusyCommentId(null);
    }
  };

  return (
    <GlassCard variant="glass" padding="lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-[#8B5CF6]" />
          <h2 className="text-base font-semibold text-[#F8FAFC]">Comments &amp; Discussion</h2>
          <Badge tone="neutral">{comments.length}</Badge>
        </div>
        {!canWrite && <Badge tone="neutral">Read-only access</Badge>}
      </div>

      {feedback && (
        <div
          role="status"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-3.5 py-2 text-xs text-[#34D399]"
        >
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {feedback}
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="font-medium text-[#34D399]/80 hover:text-[#34D399]"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2 text-xs text-[#F87171]"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="mt-4 space-y-3">
        {comments.length === 0 ? (
          <p className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-5 text-center text-sm text-[#A1AFC4]">
            No comments yet. Share triage findings or debugging notes below.
          </p>
        ) : (
          comments.map((comment) => {
            const isAuthor = comment.author?.id === currentUserId;
            const canModify = canWrite && (isAuthor || isLead);
            const isBusy = busyCommentId === comment.id;
            const isEditing = editingId === comment.id;

            return (
              <div
                key={comment.id}
                className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-[#F8FAFC]"
                      style={{
                        backgroundColor: comment.author?.avatarColor ?? '#8B5CF6',
                      }}
                    >
                      {comment.author?.initials ?? 'U'}
                    </span>
                    <div>
                      <span className="text-xs font-semibold text-[#F8FAFC]">
                        {comment.author?.fullName ?? 'Unknown User'}
                      </span>
                      <span className="ml-2 text-[11px] text-[#718096]">
                        {new Date(comment.createdAt).toLocaleString()}
                        {comment.editedAt ? ' (edited)' : ''}
                      </span>
                    </div>
                  </div>

                  {canModify && !isEditing && (
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="subtle"
                        size="sm"
                        disabled={isBusy}
                        aria-label={`Edit comment ${comment.id}`}
                        onClick={() => {
                          setEditingId(comment.id);
                          setEditBody(comment.body);
                        }}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </Button>
                      <Button
                        variant="subtle"
                        size="sm"
                        disabled={isBusy}
                        aria-label={`Delete comment ${comment.id}`}
                        onClick={() => void handleDeleteComment(comment.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                        Delete
                      </Button>
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <div className="mt-3 space-y-2.5">
                    <textarea
                      aria-label="Edit comment body"
                      rows={3}
                      value={editBody}
                      disabled={isBusy}
                      onChange={(e) => setEditBody(e.target.value)}
                      className="w-full rounded-xl border border-white/[0.12] bg-[#151E33] px-3.5 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none"
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleSaveEdit(comment.id)}
                      >
                        Save Comment
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2.5 whitespace-pre-wrap text-sm leading-relaxed text-[#E2E8F0]">
                    {comment.body}
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>

      {canWrite && (
        <form onSubmit={handleAddComment} className="mt-4 space-y-3">
          <label htmlFor="new-bug-comment" className="sr-only">
            Add a comment
          </label>
          <textarea
            id="new-bug-comment"
            rows={3}
            value={newBody}
            disabled={submitting}
            onChange={(e) => setNewBody(e.target.value)}
            placeholder="Write a debugging note, observation, or root-cause hypothesis..."
            className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3.5 py-2.5 text-sm text-[#F8FAFC] placeholder:text-[#718096] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
          />
          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="sm" disabled={submitting}>
              <Send className="h-3.5 w-3.5" />
              {submitting ? 'Posting comment...' : 'Post Comment'}
            </Button>
          </div>
        </form>
      )}
    </GlassCard>
  );
};
