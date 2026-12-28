import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bug,
  CheckCircle2,
  Clock,
  Edit3,
  ListChecks,
  Plus,
  Radio,
  Save,
  Tag,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  LiveBugPriorityBadge,
  LiveBugSeverityBadge,
  LiveBugStatusBadge,
} from '../components/BugBadges';
import { BugChecklistSection } from '../components/bug/BugChecklistSection';
import { BugClassificationPanel } from '../components/bug/BugClassificationPanel';
import { BugCommentsSection } from '../components/bug/BugCommentsSection';
import { BugEvidenceSection } from '../components/bug/BugEvidenceSection';
import { BugReproductionPanel } from '../components/bug/BugReproductionPanel';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { Input } from '../components/ui/Input';
import { useAuth } from '../context/AuthContext';
import { useBugClassification } from '../hooks/useBugClassification';
import {
  ApiError,
  assignBugRequest,
  createBugRoomRequest,
  createReproStepRequest,
  deleteReproStepRequest,
  fetchBugActivityRequest,
  fetchBugAttachmentsRequest,
  fetchBugChecklistRequest,
  fetchBugCommentsRequest,
  fetchBugDetailRequest,
  fetchBugRoomRequest,
  fetchProjectDetailRequest,
  fetchProjectMembersRequest,
  reorderReproStepsRequest,
  softDeleteBugRequest,
  updateBugRequest,
  updateBugStatusRequest,
  updateReproStepRequest,
} from '../services/api';
import {
  BugActivityItem,
  BugAttachmentItem,
  BugChecklistItem,
  BugChecklistSummary,
  BugCommentItem,
  BugDetail,
  BugPriority,
  BugReproStep,
  BugSeverity,
  BugStatus,
} from '../types/bug';
import { ProjectMemberSummary, ProjectRole } from '../types/project';
import { DebuggingRoomSummary } from '../types/room';

const ALLOWED_TRANSITIONS: Record<BugStatus, BugStatus[]> = {
  open: ['in_progress', 'resolved', 'closed'],
  in_progress: ['open', 'resolved', 'closed'],
  resolved: ['open', 'in_progress', 'closed'],
  closed: ['open', 'in_progress'],
};

const STATUS_DISPLAY: Record<BugStatus, string> = {
  open: 'Open',
  in_progress: 'In Progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

const formatActivityDescription = (event: BugActivityItem): string => {
  const next = event.newValue ?? {};
  const old = event.oldValue ?? {};

  switch (event.eventType) {
    case 'bug_created':
      return `reported ${String(next.issueKey ?? 'this bug')} (${String(next.severity ?? 'medium')} severity)`;
    case 'status_changed':
      return `changed status from ${String(old.status ?? 'previous')} to ${String(next.status ?? 'updated')}`;
    case 'bug_resolved':
      return 'marked this bug as resolved';
    case 'bug_reopened':
      return `reopened this bug to ${String(next.status ?? 'open')}`;
    case 'severity_changed':
      return `changed severity from ${String(old.severity ?? 'previous')} to ${String(next.severity ?? 'updated')}`;
    case 'priority_changed':
      return `changed priority from ${String(old.priority ?? 'previous')} to ${String(next.priority ?? 'updated')}`;
    case 'reproduction_executed':
      return `ran automated reproduction (${String(next.outcome ?? 'completed')})`;
    case 'assignee_changed':
      return next.assigneeId ? 'assigned this bug to a team member' : 'unassigned this bug';
    case 'repro_updated':
      return `updated reproduction steps (${String(next.action ?? 'modified')})`;
    case 'comment_added':
      return 'added a comment';
    case 'attachment_added':
      return `uploaded evidence "${String(next.fileName ?? 'attachment')}"`;
    case 'checklist_updated':
      return `updated investigation checklist (${String(next.action ?? 'modified')}${next.title ? `: "${String(next.title)}"` : ''})`;
    default:
      return event.eventType;
  }
};

export const BugDetailPage: React.FC = () => {
  const { bugId } = useParams<{ bugId: string }>();
  const navigate = useNavigate();
  const { user, activeWorkspaceId } = useAuth();

  const [bug, setBug] = useState<BugDetail | null>(null);
  const [effectiveRole, setEffectiveRole] = useState<ProjectRole>('viewer');
  const [projectMembers, setProjectMembers] = useState<ProjectMemberSummary[]>([]);
  const [comments, setComments] = useState<BugCommentItem[]>([]);
  const [attachments, setAttachments] = useState<BugAttachmentItem[]>([]);
  const [checklistItems, setChecklistItems] = useState<BugChecklistItem[]>([]);
  const [checklistSummary, setChecklistSummary] = useState<BugChecklistSummary>({
    total: 0,
    completed: 0,
  });
  const [confirmDeleteBug, setConfirmDeleteBug] = useState(false);
  const [deletingBug, setDeletingBug] = useState(false);
  const [activeRoom, setActiveRoom] = useState<DebuggingRoomSummary | null>(null);
  const [startingRoom, setStartingRoom] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Edit bug fields
  const [isEditingBug, setIsEditingBug] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSeverity, setEditSeverity] = useState<BugSeverity>('medium');
  const [editPriority, setEditPriority] = useState<BugPriority>('medium');
  const [editExpected, setEditExpected] = useState('');
  const [editActual, setEditActual] = useState('');
  const [editEnv, setEditEnv] = useState('');
  const [editModule, setEditModule] = useState('');
  const [savingBug, setSavingBug] = useState(false);

  // Triage controls
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [updatingAssignee, setUpdatingAssignee] = useState(false);

  // Reproduction steps state
  const [newStepInstruction, setNewStepInstruction] = useState('');
  const [newStepExpected, setNewStepExpected] = useState('');
  const [newStepActual, setNewStepActual] = useState('');
  const [addingStep, setAddingStep] = useState(false);

  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [editStepInstruction, setEditStepInstruction] = useState('');
  const [editStepExpected, setEditStepExpected] = useState('');
  const [editStepActual, setEditStepActual] = useState('');
  const [busyStepId, setBusyStepId] = useState<string | null>(null);

  const {
    loading: classifyingBug,
    result: classificationResult,
    error: classificationError,
    clearClassification,
    requestClassification,
  } = useBugClassification();

  const syncEditForm = useCallback((loaded: BugDetail) => {
    setEditTitle(loaded.title);
    setEditDescription(loaded.description ?? '');
    setEditSeverity(loaded.severity);
    setEditPriority(loaded.priority);
    setEditExpected(loaded.expectedResult ?? '');
    setEditActual(loaded.actualResult ?? '');
    setEditEnv(loaded.environment ?? '');
    setEditModule(loaded.moduleName ?? '');
    clearClassification();
  }, [clearClassification]);

  const loadBug = useCallback(async () => {
    if (!bugId) {
      setPageError('Invalid bug identifier.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setPageError(null);
    try {
      const bugRes = await fetchBugDetailRequest(bugId, activeWorkspaceId);
      setBug(bugRes.bug);
      syncEditForm(bugRes.bug);

      const [
        projRes,
        membersRes,
        commentsRes,
        attachmentsRes,
        checklistRes,
        roomRes,
      ] = await Promise.all([
        fetchProjectDetailRequest(bugRes.bug.projectId, bugRes.bug.workspaceId),
        fetchProjectMembersRequest(bugRes.bug.projectId, bugRes.bug.workspaceId),
        fetchBugCommentsRequest(bugRes.bug.id, bugRes.bug.workspaceId, bugRes.bug.projectId),
        fetchBugAttachmentsRequest(
          bugRes.bug.id,
          bugRes.bug.workspaceId,
          bugRes.bug.projectId
        ),
        fetchBugChecklistRequest(
          bugRes.bug.id,
          bugRes.bug.workspaceId,
          bugRes.bug.projectId
        ),
        fetchBugRoomRequest(bugRes.bug.id, bugRes.bug.workspaceId, bugRes.bug.projectId),
      ]);
      setEffectiveRole(projRes.project.effectiveRole);
      setProjectMembers(membersRes.members);
      setComments(commentsRes.comments);
      setAttachments(attachmentsRes.attachments);
      setChecklistItems(checklistRes.items);
      setChecklistSummary(checklistRes.summary);
      setActiveRoom(roomRes.room);
    } catch (error) {
      setBug(null);
      setComments([]);
      setAttachments([]);
      setChecklistItems([]);
      setChecklistSummary({ total: 0, completed: 0 });
      setActiveRoom(null);
      setPageError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load bug report in the active workspace.'
      );
    } finally {
      setLoading(false);
    }
  }, [bugId, activeWorkspaceId, syncEditForm]);

  const refreshActivityTimeline = useCallback(async () => {
    if (!bug) return;
    try {
      const res = await fetchBugActivityRequest(
        bug.id,
        bug.workspaceId,
        bug.projectId
      );
      setBug((prev) =>
        prev ? { ...prev, activityEvents: res.activityEvents } : prev
      );
    } catch {
      // Non-fatal background activity refresh
    }
  }, [bug]);

  const handleSoftDeleteBug = async () => {
    if (!bug) return;
    setActionError(null);
    setDeletingBug(true);
    try {
      const res = await softDeleteBugRequest(
        bug.id,
        bug.workspaceId,
        bug.projectId
      );
      navigate(`/bugs?projectId=${bug.projectId}`, {
        replace: true,
        state: {
          notice: res.message,
        },
      });
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to delete bug report.'
      );
      setConfirmDeleteBug(false);
    } finally {
      setDeletingBug(false);
    }
  };

  const handleOpenOrCreateRoom = async () => {
    if (!bug) return;
    if (activeRoom && activeRoom.status === 'active') {
      navigate(`/rooms/${activeRoom.id}`);
      return;
    }

    setActionError(null);
    setStartingRoom(true);
    try {
      const res = await createBugRoomRequest(
        bug.id,
        bug.workspaceId,
        bug.projectId
      );
      setActiveRoom(res.room);
      navigate(`/rooms/${res.room.id}`);
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 409) {
        const lookup = await fetchBugRoomRequest(
          bug.id,
          bug.workspaceId,
          bug.projectId
        );
        if (lookup.room) {
          setActiveRoom(lookup.room);
          navigate(`/rooms/${lookup.room.id}`);
          return;
        }
      }
      setActionError(
        error instanceof ApiError
          ? error.message
          : 'Unable to open debugging room.'
      );
    } finally {
      setStartingRoom(false);
    }
  };

  useEffect(() => {
    setFeedback(null);
    setActionError(null);
    setIsEditingBug(false);
    setEditingStepId(null);
    setConfirmDeleteBug(false);
    void loadBug();
  }, [loadBug]);

  const canWrite = effectiveRole !== 'viewer';
  const canDeleteBug =
    canWrite && (effectiveRole === 'lead' || bug?.reporter?.id === user?.id);

  const handleSaveBugEdits = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!bug || !canWrite) return;

    setActionError(null);
    setFeedback(null);

    const trimmedTitle = editTitle.trim();
    if (trimmedTitle.length < 3) {
      setActionError('Bug title must be at least 3 characters long.');
      return;
    }

    setSavingBug(true);
    try {
      const res = await updateBugRequest(
        bug.id,
        {
          title: trimmedTitle,
          description: editDescription.trim() || null,
          severity: editSeverity,
          priority: editPriority,
          expectedResult: editExpected.trim() || null,
          actualResult: editActual.trim() || null,
          environment: editEnv.trim() || null,
          moduleName: editModule.trim() || null,
        },
        bug.workspaceId,
        bug.projectId
      );
      setBug(res.bug);
      syncEditForm(res.bug);
      setIsEditingBug(false);
      setFeedback('Bug details updated successfully.');
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to update bug report.'
      );
    } finally {
      setSavingBug(false);
    }
  };

  const handleStatusChange = async (nextStatus: BugStatus) => {
    if (!bug || !canWrite || nextStatus === bug.status) return;

    setActionError(null);
    setFeedback(null);
    setUpdatingStatus(true);
    try {
      const res = await updateBugStatusRequest(
        bug.id,
        nextStatus,
        bug.workspaceId,
        bug.projectId
      );
      setBug(res.bug);
      setFeedback(`Status changed to ${STATUS_DISPLAY[res.bug.status]}.`);
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to change bug status.'
      );
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleAssigneeChange = async (nextAssigneeId: string) => {
    if (!bug || !canWrite) return;

    const normalized = nextAssigneeId === '' ? null : nextAssigneeId;
    if ((bug.assignee?.id ?? null) === normalized) return;

    setActionError(null);
    setFeedback(null);
    setUpdatingAssignee(true);
    try {
      const res = await assignBugRequest(
        bug.id,
        normalized,
        bug.workspaceId,
        bug.projectId
      );
      setBug(res.bug);
      setFeedback(
        res.bug.assignee
          ? `Assigned bug to ${res.bug.assignee.fullName}.`
          : 'Bug unassigned.'
      );
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to update bug assignee.'
      );
    } finally {
      setUpdatingAssignee(false);
    }
  };

  const handleAddStep = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!bug || !canWrite) return;

    const instruction = newStepInstruction.trim();
    if (!instruction) {
      setActionError('Reproduction step instruction cannot be empty.');
      return;
    }

    setActionError(null);
    setFeedback(null);
    setAddingStep(true);
    try {
      const res = await createReproStepRequest(
        bug.id,
        {
          instruction,
          expectedResult: newStepExpected.trim() || undefined,
          actualResult: newStepActual.trim() || undefined,
        },
        bug.workspaceId,
        bug.projectId
      );
      setBug((prev) =>
        prev
          ? { ...prev, reproductionSteps: res.steps, reproStepCount: res.steps.length }
          : prev
      );
      setNewStepInstruction('');
      setNewStepExpected('');
      setNewStepActual('');
      setFeedback('Reproduction step added.');
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to add reproduction step.'
      );
    } finally {
      setAddingStep(false);
    }
  };

  const startEditStep = (step: BugReproStep) => {
    setEditingStepId(step.id);
    setEditStepInstruction(step.instruction);
    setEditStepExpected(step.expectedResult ?? '');
    setEditStepActual(step.actualResult ?? '');
  };

  const handleSaveStep = async (stepId: string) => {
    if (!bug || !canWrite) return;

    const instruction = editStepInstruction.trim();
    if (!instruction) {
      setActionError('Reproduction step instruction cannot be empty.');
      return;
    }

    setActionError(null);
    setFeedback(null);
    setBusyStepId(stepId);
    try {
      const res = await updateReproStepRequest(
        bug.id,
        stepId,
        {
          instruction,
          expectedResult: editStepExpected.trim() || null,
          actualResult: editStepActual.trim() || null,
        },
        bug.workspaceId,
        bug.projectId
      );
      setBug((prev) => (prev ? { ...prev, reproductionSteps: res.steps } : prev));
      setEditingStepId(null);
      setFeedback('Reproduction step updated.');
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to update reproduction step.'
      );
    } finally {
      setBusyStepId(null);
    }
  };

  const handleMoveStep = async (index: number, direction: -1 | 1) => {
    if (!bug || !canWrite) return;

    const targetIndex = index + direction;
    const steps = bug.reproductionSteps;
    if (targetIndex < 0 || targetIndex >= steps.length) return;

    const reordered = [...steps];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIndex, 0, moved);

    setActionError(null);
    setFeedback(null);
    setBusyStepId(moved.id);
    try {
      const res = await reorderReproStepsRequest(
        bug.id,
        reordered.map((s) => s.id),
        bug.workspaceId,
        bug.projectId
      );
      setBug((prev) => (prev ? { ...prev, reproductionSteps: res.steps } : prev));
      setFeedback('Reproduction steps reordered.');
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to reorder reproduction steps.'
      );
    } finally {
      setBusyStepId(null);
    }
  };

  const handleDeleteStep = async (stepId: string) => {
    if (!bug || !canWrite) return;

    setActionError(null);
    setFeedback(null);
    setBusyStepId(stepId);
    try {
      const res = await deleteReproStepRequest(
        bug.id,
        stepId,
        bug.workspaceId,
        bug.projectId
      );
      setBug((prev) =>
        prev
          ? { ...prev, reproductionSteps: res.steps, reproStepCount: res.steps.length }
          : prev
      );
      if (editingStepId === stepId) {
        setEditingStepId(null);
      }
      setFeedback('Reproduction step deleted.');
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to delete reproduction step.'
      );
    } finally {
      setBusyStepId(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Link
          to="/bugs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Bug Reports
        </Link>
        <GlassCard variant="glass" padding="lg">
          <div className="animate-pulse space-y-4">
            <div className="h-6 w-1/2 rounded bg-white/[0.08]" />
            <div className="h-24 w-full rounded bg-white/[0.06]" />
          </div>
        </GlassCard>
      </div>
    );
  }

  if (pageError || !bug) {
    return (
      <div className="space-y-6">
        <Link
          to="/bugs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Bug Reports
        </Link>
        <GlassCard variant="glass" padding="lg">
          <div className="py-6 text-center">
            <AlertCircle className="mx-auto h-10 w-10 text-[#F87171]" />
            <h1 className="mt-3 text-lg font-semibold text-[#F8FAFC]">
              Bug Report Unavailable
            </h1>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
              {pageError ?? 'This bug report could not be loaded.'}
            </p>
            <div className="mt-5">
              <Link to="/bugs">
                <Button variant="primary" size="md">
                  Return to Bug Reports
                </Button>
              </Link>
            </div>
          </div>
        </GlassCard>
      </div>
    );
  }

  const allowedNextStatuses = ALLOWED_TRANSITIONS[bug.status];

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/bugs?projectId=${bug.projectId}`}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] transition-colors hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to {bug.projectName} Bugs
        </Link>

        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#8B5CF6]">
                <Bug className="h-4 w-4" />
              </span>
              <span className="rounded-md border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-[#C4B5FD]">
                {bug.issueKey}
              </span>
              <LiveBugStatusBadge status={bug.status} />
              <LiveBugSeverityBadge severity={bug.severity} />
              <LiveBugPriorityBadge priority={bug.priority} />
            </div>

            <h1 className="mt-2.5 text-2xl font-semibold tracking-tight text-[#F8FAFC]">
              {bug.title}
            </h1>

            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[#A1AFC4]">
              <span>Project: {bug.projectName}</span>
              {bug.reporter && <span>Reported by {bug.reporter.fullName}</span>}
              {bug.environment && (
                <span className="rounded border border-white/[0.12] bg-white/[0.05] px-2 py-0.5">
                  {bug.environment}
                </span>
              )}
              {bug.moduleName && (
                <span className="font-mono text-[#718096]">{bug.moduleName}</span>
              )}
              <Badge tone="neutral">Your project role: {effectiveRole}</Badge>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canWrite && (
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  if (isEditingBug) {
                    clearClassification();
                  }
                  setIsEditingBug((prev) => !prev);
                }}
              >
                <Edit3 className="h-4 w-4" />
                {isEditingBug ? 'Close Editor' : 'Edit Bug'}
              </Button>
            )}
            {canDeleteBug && !confirmDeleteBug && (
              <Button
                variant="subtle"
                size="md"
                onClick={() => setConfirmDeleteBug(true)}
                className="border-[#F87171]/35 text-[#F87171] hover:bg-[#F87171]/15"
              >
                <Trash2 className="h-4 w-4" />
                Delete Bug
              </Button>
            )}
            {canDeleteBug && confirmDeleteBug && (
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={deletingBug}
                  onClick={() => setConfirmDeleteBug(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={deletingBug}
                  onClick={() => void handleSoftDeleteBug()}
                  className="bg-[#DC2626] border-[#EF4444] hover:bg-[#B91C1C]"
                >
                  {deletingBug ? 'Deleting...' : 'Confirm Delete Bug'}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-4 py-3 text-sm text-[#34D399]"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedback}
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium text-[#34D399]/80 hover:text-[#34D399]"
          >
            Dismiss
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-sm text-[#F87171]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Live Debugging Room Entry Point */}
      <GlassCard variant="glass" padding="lg">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-[#22D3EE]" />
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                Real-Time Debugging Room
              </h2>
              {activeRoom ? (
                <Badge tone="success" dot>
                  Active ({activeRoom.participantCount} online)
                </Badge>
              ) : (
                <Badge tone="neutral">No active room</Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-[#A1AFC4]">
              {activeRoom
                ? 'Join the live debugging session for real-time team presence.'
                : canWrite
                  ? 'Start a dedicated debugging session for teammates investigating this defect.'
                  : 'No active debugging room has been started for this bug yet.'}
            </p>
          </div>

          {(activeRoom || canWrite) && (
            <Button
              variant="primary"
              size="md"
              disabled={startingRoom}
              onClick={() => void handleOpenOrCreateRoom()}
            >
              <Radio className="h-4 w-4" />
              {startingRoom
                ? 'Starting room...'
                : activeRoom
                  ? 'Open Debugging Room'
                  : 'Start Debugging Room'}
            </Button>
          )}
        </div>
      </GlassCard>

      {/* Triage Controls: Status & Assignee */}
      <GlassCard variant="glass" padding="lg">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div>
            <label
              htmlFor="bug-status-select"
              className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
            >
              Bug status
            </label>
            <select
              id="bug-status-select"
              aria-label="Update bug status"
              value={bug.status}
              disabled={!canWrite || updatingStatus}
              onChange={(e) => void handleStatusChange(e.target.value as BugStatus)}
              className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40 disabled:opacity-60"
            >
              <option value={bug.status} disabled>
                {STATUS_DISPLAY[bug.status]} (Current)
              </option>
              {allowedNextStatuses.map((statusOpt) => (
                <option key={statusOpt} value={statusOpt}>
                  {STATUS_DISPLAY[statusOpt]}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-[11px] text-[#718096]">
              Allowed next transitions:{' '}
              {allowedNextStatuses.map((s) => STATUS_DISPLAY[s]).join(', ')}.
            </p>
          </div>

          <div>
            <label
              htmlFor="bug-assignee-select"
              className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4]"
            >
              <UserCheck className="h-3.5 w-3.5 text-[#22D3EE]" />
              Assignee
            </label>
            <select
              id="bug-assignee-select"
              aria-label="Assign bug to developer"
              value={bug.assignee?.id ?? ''}
              disabled={!canWrite || updatingAssignee}
              onChange={(e) => void handleAssigneeChange(e.target.value)}
              className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40 disabled:opacity-60"
            >
              <option value="">Unassigned</option>
              {projectMembers.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.fullName} ({member.role})
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-[11px] text-[#718096]">
              Only active project members can be assigned to defects in this project.
            </p>
          </div>
        </div>
      </GlassCard>

      {/* Bug Details / Edit Form */}
      {isEditingBug && canWrite ? (
        <GlassCard variant="elevated" padding="lg">
          <h2 className="text-base font-semibold text-[#F8FAFC]">Edit Bug Report</h2>
          <form onSubmit={handleSaveBugEdits} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label
                  htmlFor="edit-bug-title"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Bug title
                </label>
                <Input
                  id="edit-bug-title"
                  surface="solid"
                  value={editTitle}
                  onChange={(e) => {
                    setEditTitle(e.target.value);
                    clearClassification();
                  }}
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="edit-bug-severity"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Severity
                </label>
                <select
                  id="edit-bug-severity"
                  value={editSeverity}
                  onChange={(e) => setEditSeverity(e.target.value as BugSeverity)}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC]"
                >
                  <option value="critical">Critical</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="edit-bug-priority"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Priority
                </label>
                <select
                  id="edit-bug-priority"
                  value={editPriority}
                  onChange={(e) => setEditPriority(e.target.value as BugPriority)}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC]"
                >
                  <option value="urgent">Urgent</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="edit-bug-env"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Environment
                </label>
                <Input
                  id="edit-bug-env"
                  surface="solid"
                  value={editEnv}
                  onChange={(e) => setEditEnv(e.target.value)}
                />
              </div>

              <div>
                <label
                  htmlFor="edit-bug-module"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Module
                </label>
                <Input
                  id="edit-bug-module"
                  surface="solid"
                  value={editModule}
                  onChange={(e) => setEditModule(e.target.value)}
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="edit-bug-desc"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Description
                </label>
                <textarea
                  id="edit-bug-desc"
                  rows={3}
                  value={editDescription}
                  onChange={(e) => {
                    setEditDescription(e.target.value);
                    clearClassification();
                  }}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3.5 py-2.5 text-sm text-[#F8FAFC]"
                />
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-[#718096]">
                    Request an advisory category suggestion based on the updated bug details.
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="edit-suggest-bug-category-btn"
                    disabled={
                      editTitle.trim().length === 0 ||
                      editDescription.trim().length === 0 ||
                      classifyingBug
                    }
                    onClick={() =>
                      void requestClassification({
                        projectId: bug.projectId,
                        workspaceId: bug.workspaceId,
                        title: editTitle,
                        description: editDescription,
                        expectedResult: editExpected,
                        actualResult: editActual,
                        topK: 3,
                      })
                    }
                  >
                    <Tag className="h-3.5 w-3.5 text-[#22D3EE]" />
                    {classifyingBug ? 'Classifying...' : 'Suggest Bug Category'}
                  </Button>
                </div>
              </div>

              <div className="sm:col-span-2">
                <BugClassificationPanel
                  loading={classifyingBug}
                  result={classificationResult}
                  error={classificationError}
                  canRetry={
                    editTitle.trim().length > 0 &&
                    editDescription.trim().length > 0 &&
                    !classifyingBug
                  }
                  onRetry={() =>
                    void requestClassification({
                      projectId: bug.projectId,
                      workspaceId: bug.workspaceId,
                      title: editTitle,
                      description: editDescription,
                      expectedResult: editExpected,
                      actualResult: editActual,
                      topK: 3,
                    })
                  }
                  onClear={clearClassification}
                />
              </div>

              <div>
                <label
                  htmlFor="edit-bug-expected"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Expected result
                </label>
                <textarea
                  id="edit-bug-expected"
                  rows={2}
                  value={editExpected}
                  onChange={(e) => {
                    setEditExpected(e.target.value);
                    clearClassification();
                  }}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3.5 py-2 text-sm text-[#F8FAFC]"
                />
              </div>

              <div>
                <label
                  htmlFor="edit-bug-actual"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Actual result
                </label>
                <textarea
                  id="edit-bug-actual"
                  rows={2}
                  value={editActual}
                  onChange={(e) => {
                    setEditActual(e.target.value);
                    clearClassification();
                  }}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3.5 py-2 text-sm text-[#F8FAFC]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                size="md"
                onClick={() => {
                  syncEditForm(bug);
                  setIsEditingBug(false);
                }}
                disabled={savingBug}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="md" disabled={savingBug}>
                <Save className="h-4 w-4" />
                {savingBug ? 'Saving...' : 'Save Bug Changes'}
              </Button>
            </div>
          </form>
        </GlassCard>
      ) : (
        <GlassCard variant="glass" padding="lg">
          <h2 className="text-base font-semibold text-[#F8FAFC]">Bug Specification</h2>
          <div className="mt-4 space-y-4 text-sm">
            <div>
              <div className="text-xs font-medium uppercase tracking-wider text-[#718096]">
                Description
              </div>
              <p className="mt-1 whitespace-pre-wrap text-[#E2E8F0]">
                {bug.description || 'No description provided.'}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-[#34D399]/20 bg-[#34D399]/[0.05] p-3.5">
                <div className="text-xs font-medium text-[#34D399]">Expected Result</div>
                <p className="mt-1 whitespace-pre-wrap text-sm text-[#E2E8F0]">
                  {bug.expectedResult || 'Not specified.'}
                </p>
              </div>
              <div className="rounded-xl border border-[#F87171]/20 bg-[#F87171]/[0.05] p-3.5">
                <div className="text-xs font-medium text-[#F87171]">Actual Result</div>
                <p className="mt-1 whitespace-pre-wrap text-sm text-[#E2E8F0]">
                  {bug.actualResult || 'Not specified.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-4 border-t border-white/[0.08] pt-3 text-xs text-[#718096]">
              <span>Created: {new Date(bug.createdAt).toLocaleString()}</span>
              <span>Updated: {new Date(bug.updatedAt).toLocaleString()}</span>
              {bug.resolvedAt && (
                <span>Resolved: {new Date(bug.resolvedAt).toLocaleString()}</span>
              )}
              {bug.closedAt && (
                <span>Closed: {new Date(bug.closedAt).toLocaleString()}</span>
              )}
            </div>
          </div>
        </GlassCard>
      )}

      {/* Reproduction Steps Manager */}
      <GlassCard variant="glass" padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ListChecks className="h-4 w-4 text-[#22D3EE]" />
            <h2 className="text-base font-semibold text-[#F8FAFC]">Reproduction Steps</h2>
            <Badge tone="neutral">{bug.reproductionSteps.length}</Badge>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          {bug.reproductionSteps.length === 0 ? (
            <p className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-5 text-center text-sm text-[#A1AFC4]">
              No reproduction steps documented yet.
            </p>
          ) : (
            bug.reproductionSteps.map((step, index) => {
              const isBusy = busyStepId === step.id;
              const isEditingThis = editingStepId === step.id;

              return (
                <div
                  key={step.id}
                  className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-4"
                >
                  {isEditingThis && canWrite ? (
                    <div className="space-y-3">
                      <div className="text-xs font-semibold text-[#C4B5FD]">
                        Editing Step {step.stepOrder}
                      </div>
                      <Input
                        surface="solid"
                        aria-label="Edit step instruction"
                        value={editStepInstruction}
                        onChange={(e) => setEditStepInstruction(e.target.value)}
                      />
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Input
                          surface="solid"
                          aria-label="Edit step expected result"
                          value={editStepExpected}
                          onChange={(e) => setEditStepExpected(e.target.value)}
                          placeholder="Expected result (optional)"
                        />
                        <Input
                          surface="solid"
                          aria-label="Edit step actual result"
                          value={editStepActual}
                          onChange={(e) => setEditStepActual(e.target.value)}
                          placeholder="Actual result (optional)"
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditingStepId(null)}
                          disabled={isBusy}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => void handleSaveStep(step.id)}
                          disabled={isBusy}
                        >
                          Save Step
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="flex items-start gap-3">
                        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 font-mono text-xs font-semibold text-[#C4B5FD]">
                          {step.stepOrder}
                        </span>
                        <div className="space-y-1">
                          <p className="text-sm font-medium text-[#F8FAFC]">
                            {step.instruction}
                          </p>
                          {(step.expectedResult || step.actualResult) && (
                            <div className="flex flex-wrap gap-4 text-xs text-[#A1AFC4]">
                              {step.expectedResult && (
                                <span>
                                  <strong className="text-[#34D399]">Expected:</strong>{' '}
                                  {step.expectedResult}
                                </span>
                              )}
                              {step.actualResult && (
                                <span>
                                  <strong className="text-[#F87171]">Actual:</strong>{' '}
                                  {step.actualResult}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {canWrite && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            variant="subtle"
                            size="sm"
                            aria-label={`Move step ${step.stepOrder} up`}
                            disabled={isBusy || index === 0}
                            onClick={() => void handleMoveStep(index, -1)}
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="subtle"
                            size="sm"
                            aria-label={`Move step ${step.stepOrder} down`}
                            disabled={
                              isBusy || index === bug.reproductionSteps.length - 1
                            }
                            onClick={() => void handleMoveStep(index, 1)}
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="subtle"
                            size="sm"
                            aria-label={`Edit step ${step.stepOrder}`}
                            disabled={isBusy}
                            onClick={() => startEditStep(step)}
                          >
                            Edit
                          </Button>
                          <Button
                            variant="subtle"
                            size="sm"
                            aria-label={`Delete step ${step.stepOrder}`}
                            disabled={isBusy}
                            onClick={() => void handleDeleteStep(step.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {canWrite && (
          <form
            onSubmit={handleAddStep}
            className="mt-4 rounded-xl border border-white/[0.10] bg-[#151E33]/75 p-4 space-y-3"
          >
            <div className="text-xs font-medium text-[#F8FAFC]">
              Add Reproduction Step
            </div>
            <Input
              surface="solid"
              aria-label="New reproduction step instruction"
              value={newStepInstruction}
              onChange={(e) => setNewStepInstruction(e.target.value)}
              placeholder="Describe the action to reproduce this issue..."
              disabled={addingStep}
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                surface="solid"
                aria-label="New reproduction step expected result"
                value={newStepExpected}
                onChange={(e) => setNewStepExpected(e.target.value)}
                placeholder="Expected step outcome (optional)"
                disabled={addingStep}
              />
              <Input
                surface="solid"
                aria-label="New reproduction step actual result"
                value={newStepActual}
                onChange={(e) => setNewStepActual(e.target.value)}
                placeholder="Actual step outcome (optional)"
                disabled={addingStep}
              />
            </div>
            <div className="flex justify-end">
              <Button type="submit" variant="primary" size="sm" disabled={addingStep}>
                <Plus className="h-3.5 w-3.5" />
                {addingStep ? 'Adding step...' : 'Add Reproduction Step'}
              </Button>
            </div>
          </form>
        )}
      </GlassCard>

      {/* Automated Browser Reproduction */}
      <BugReproductionPanel
        bugId={bug.id}
        workspaceId={bug.workspaceId}
        projectId={bug.projectId}
        effectiveRole={effectiveRole}
        onRunCompleted={(run) => {
          const hasPersisted = run.artifacts.some(
            (artifact) => artifact.storageStatus === 'persisted'
          );
          if (hasPersisted) {
            void fetchBugAttachmentsRequest(bug.id, bug.workspaceId, bug.projectId)
              .then((res) => setAttachments(res.attachments))
              .catch(() => undefined);
            void refreshActivityTimeline();
          }
        }}
        onArtifactDeleted={(attachmentId) => {
          setAttachments((prev) => prev.filter((item) => item.id !== attachmentId));
        }}
      />

      {/* Investigation Checklist */}
      <BugChecklistSection
        bugId={bug.id}
        workspaceId={bug.workspaceId}
        projectId={bug.projectId}
        items={checklistItems}
        summary={checklistSummary}
        effectiveRole={effectiveRole}
        onChecklistChanged={(nextItems, nextSummary, refreshActivity) => {
          setChecklistItems(nextItems);
          setChecklistSummary(nextSummary);
          if (refreshActivity) {
            void refreshActivityTimeline();
          }
        }}
      />

      {/* Evidence Attachments */}
      <BugEvidenceSection
        bugId={bug.id}
        workspaceId={bug.workspaceId}
        projectId={bug.projectId}
        attachments={attachments}
        currentUserId={user?.id}
        effectiveRole={effectiveRole}
        onAttachmentsChanged={(nextAttachments, refreshActivity) => {
          setAttachments(nextAttachments);
          if (refreshActivity) {
            void refreshActivityTimeline();
          }
        }}
      />

      {/* Comments & Discussion */}
      <BugCommentsSection
        bugId={bug.id}
        workspaceId={bug.workspaceId}
        projectId={bug.projectId}
        comments={comments}
        currentUserId={user?.id}
        effectiveRole={effectiveRole}
        onCommentsChanged={(nextComments, refreshActivity) => {
          setComments(nextComments);
          if (refreshActivity) {
            void refreshActivityTimeline();
          }
        }}
      />

      {/* Complete Chronological Activity Timeline */}
      <GlassCard variant="glass" padding="lg">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-[#8B5CF6]" />
            <h2 className="text-base font-semibold text-[#F8FAFC]">Activity Timeline</h2>
            <Badge tone="neutral">{bug.activityEvents.length}</Badge>
          </div>
          <span className="text-[11px] text-[#718096]">Chronological order</span>
        </div>

        {bug.activityEvents.length === 0 ? (
          <p className="mt-3 text-xs text-[#718096]">No recorded activity events yet.</p>
        ) : (
          <ul className="mt-4 space-y-2.5" data-testid="bug-activity-timeline">
            {bug.activityEvents.map((event) => (
              <li
                key={event.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#11182A]/60 px-3.5 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral">{event.eventType}</Badge>
                  <span className="font-medium text-[#F8FAFC]">
                    {event.actor?.fullName ?? 'System'}
                  </span>
                  <span className="text-[#A1AFC4]">
                    {formatActivityDescription(event)}
                  </span>
                </div>
                <span className="text-[#718096]">
                  {new Date(event.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </GlassCard>
    </div>
  );
};
