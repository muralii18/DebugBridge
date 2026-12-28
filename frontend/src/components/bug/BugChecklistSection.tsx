import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CheckSquare,
  Edit3,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  ApiError,
  createChecklistItemRequest,
  deleteChecklistItemRequest,
  updateChecklistItemRequest,
} from '../../services/api';
import { BugChecklistItem, BugChecklistSummary } from '../../types/bug';
import { ProjectRole } from '../../types/project';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { GlassCard } from '../ui/GlassCard';
import { Input } from '../ui/Input';

interface BugChecklistSectionProps {
  bugId: string;
  workspaceId: string;
  projectId: string;
  items: BugChecklistItem[];
  summary: BugChecklistSummary;
  effectiveRole: ProjectRole;
  onChecklistChanged: (
    nextItems: BugChecklistItem[],
    nextSummary: BugChecklistSummary,
    refreshActivity?: boolean
  ) => void;
}

export const BugChecklistSection: React.FC<BugChecklistSectionProps> = ({
  bugId,
  workspaceId,
  projectId,
  items,
  summary,
  effectiveRole,
  onChecklistChanged,
}) => {
  const [newTitle, setNewTitle] = useState('');
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canWrite = effectiveRole !== 'viewer';
  const percent =
    summary.total > 0 ? Math.round((summary.completed / summary.total) * 100) : 0;

  const handleAddItem = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canWrite) return;

    const trimmed = newTitle.trim();
    if (!trimmed) {
      setError('Checklist item description cannot be empty.');
      return;
    }

    setError(null);
    setFeedback(null);
    setAdding(true);
    try {
      const res = await createChecklistItemRequest(
        bugId,
        trimmed,
        workspaceId,
        projectId
      );
      onChecklistChanged(res.items, res.summary, true);
      setNewTitle('');
      setFeedback('Checklist item added.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to add checklist item.');
    } finally {
      setAdding(false);
    }
  };

  const handleToggleCompleted = async (item: BugChecklistItem) => {
    if (!canWrite) return;

    setError(null);
    setFeedback(null);
    setBusyItemId(item.id);
    try {
      const res = await updateChecklistItemRequest(
        bugId,
        item.id,
        { isCompleted: !item.isCompleted },
        workspaceId,
        projectId
      );
      onChecklistChanged(res.items, res.summary, true);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to update checklist item.'
      );
    } finally {
      setBusyItemId(null);
    }
  };

  const handleSaveEdit = async (itemId: string) => {
    if (!canWrite) return;

    const trimmed = editTitle.trim();
    if (!trimmed) {
      setError('Checklist item description cannot be empty.');
      return;
    }

    setError(null);
    setFeedback(null);
    setBusyItemId(itemId);
    try {
      const res = await updateChecklistItemRequest(
        bugId,
        itemId,
        { title: trimmed },
        workspaceId,
        projectId
      );
      onChecklistChanged(res.items, res.summary, true);
      setEditingId(null);
      setFeedback('Checklist item updated.');
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to update checklist item.'
      );
    } finally {
      setBusyItemId(null);
    }
  };

  const handleDeleteItem = async (itemId: string) => {
    if (!canWrite) return;

    setError(null);
    setFeedback(null);
    setBusyItemId(itemId);
    try {
      const res = await deleteChecklistItemRequest(
        bugId,
        itemId,
        workspaceId,
        projectId
      );
      onChecklistChanged(res.items, res.summary, true);
      if (editingId === itemId) {
        setEditingId(null);
      }
      setFeedback('Checklist item removed.');
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to delete checklist item.'
      );
    } finally {
      setBusyItemId(null);
    }
  };

  return (
    <GlassCard variant="glass" padding="lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CheckSquare className="h-4 w-4 text-[#34D399]" />
          <h2 className="text-base font-semibold text-[#F8FAFC]">Investigation Checklist</h2>
          <Badge tone={summary.completed === summary.total && summary.total > 0 ? 'success' : 'neutral'}>
            {summary.completed} of {summary.total} completed
          </Badge>
        </div>
        {summary.total > 0 && (
          <span className="text-xs font-medium text-[#A1AFC4] tabular-nums">
            {percent}%
          </span>
        )}
      </div>

      {summary.total > 0 && (
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#34D399] transition-all duration-200"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}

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

      <div className="mt-4 space-y-2.5">
        {items.length === 0 ? (
          <p className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-5 text-center text-sm text-[#A1AFC4]">
            No investigation checklist items added yet.
          </p>
        ) : (
          items.map((item) => {
            const isBusy = busyItemId === item.id;
            const isEditing = editingId === item.id;

            return (
              <div
                key={item.id}
                className="flex flex-col gap-2.5 rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                {isEditing && canWrite ? (
                  <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center">
                    <Input
                      surface="solid"
                      aria-label="Edit checklist item description"
                      value={editTitle}
                      disabled={isBusy}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                    <div className="flex items-center gap-1.5 shrink-0">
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
                        onClick={() => void handleSaveEdit(item.id)}
                      >
                        Save Item
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={item.isCompleted}
                        disabled={!canWrite || isBusy}
                        aria-label={`Toggle checklist item: ${item.title}`}
                        onChange={() => void handleToggleCompleted(item)}
                        className="mt-1 h-4 w-4 rounded border-white/25 bg-[#151E33] text-[#8B5CF6] focus:ring-[#8B5CF6]"
                      />
                      <div className="min-w-0">
                        <div
                          className={[
                            'text-sm font-medium',
                            item.isCompleted
                              ? 'line-through text-[#718096]'
                              : 'text-[#F8FAFC]',
                          ].join(' ')}
                        >
                          {item.title}
                        </div>
                        {item.isCompleted && item.completedBy && (
                          <div className="mt-0.5 text-[11px] text-[#34D399]/90">
                            Completed by {item.completedBy.fullName}
                            {item.completedAt
                              ? ` on ${new Date(item.completedAt).toLocaleString()}`
                              : ''}
                          </div>
                        )}
                      </div>
                    </div>

                    {canWrite && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                          variant="subtle"
                          size="sm"
                          disabled={isBusy}
                          aria-label={`Edit checklist item: ${item.title}`}
                          onClick={() => {
                            setEditingId(item.id);
                            setEditTitle(item.title);
                          }}
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                        <Button
                          variant="subtle"
                          size="sm"
                          disabled={isBusy}
                          aria-label={`Delete checklist item: ${item.title}`}
                          onClick={() => void handleDeleteItem(item.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                          Delete
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      {canWrite && (
        <form onSubmit={handleAddItem} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <div className="flex-1">
            <label htmlFor="new-checklist-item" className="sr-only">
              Add investigation checklist item
            </label>
            <Input
              id="new-checklist-item"
              surface="solid"
              value={newTitle}
              disabled={adding}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Add verification task or debugging step..."
            />
          </div>
          <Button type="submit" variant="primary" size="md" disabled={adding}>
            <Plus className="h-4 w-4" />
            {adding ? 'Adding...' : 'Add Checklist Item'}
          </Button>
        </form>
      )}
    </GlassCard>
  );
};
