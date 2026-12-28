import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  CheckCircle2,
  FolderKanban,
  GitBranch,
  Save,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ProjectHealthBadge } from '../components/StatusBadge';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { Input } from '../components/ui/Input';
import { useAuth } from '../context/AuthContext';
import {
  addProjectMemberRequest,
  ApiError,
  archiveProjectRequest,
  fetchProjectDetailRequest,
  fetchProjectMembersRequest,
  fetchWorkspaceMembersRequest,
  removeProjectMemberRequest,
  updateProjectMemberRoleRequest,
  updateProjectRequest,
} from '../services/api';
import {
  ProjectHealthStatus,
  ProjectMemberSummary,
  ProjectRole,
  ProjectSummary,
  WorkspaceMemberOption,
} from '../types/project';

const ISSUE_PREFIX_REGEX = /^[A-Z][A-Z0-9]{1,9}$/;
const PROJECT_ROLE_OPTIONS: ProjectRole[] = ['lead', 'contributor', 'triager', 'viewer'];

const ROLE_TONE: Record<ProjectRole, 'violet' | 'blue' | 'cyan' | 'neutral'> = {
  lead: 'violet',
  contributor: 'blue',
  triager: 'cyan',
  viewer: 'neutral',
};

const toDisplayHealth = (
  status: ProjectHealthStatus
): 'Healthy' | 'Attention' | 'Critical' => {
  if (status === 'critical') return 'Critical';
  if (status === 'attention') return 'Attention';
  return 'Healthy';
};

export const ProjectDetailPage: React.FC = () => {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const { activeWorkspaceId, refreshWorkspaces } = useAuth();

  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [members, setMembers] = useState<ProjectMemberSummary[]>([]);
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMemberOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Edit project form
  const [editName, setEditName] = useState('');
  const [editPrefix, setEditPrefix] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editRepo, setEditRepo] = useState('');
  const [editEnv, setEditEnv] = useState('production');
  const [editHealth, setEditHealth] = useState<ProjectHealthStatus>('healthy');
  const [savingProject, setSavingProject] = useState(false);

  // Add member form
  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedRole, setSelectedRole] = useState<ProjectRole>('contributor');
  const [addingMember, setAddingMember] = useState(false);

  // Member row action tracking
  const [updatingMemberUserId, setUpdatingMemberUserId] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);

  const populateForm = useCallback((loaded: ProjectSummary) => {
    setEditName(loaded.name);
    setEditPrefix(loaded.issuePrefix);
    setEditDescription(loaded.description ?? '');
    setEditRepo(loaded.repositorySlug ?? '');
    setEditEnv(loaded.environment);
    setEditHealth(loaded.healthStatus);
  }, []);

  const loadProjectData = useCallback(async () => {
    if (!projectId) {
      setPageError('Invalid project identifier.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setPageError(null);
    try {
      const [detailRes, membersRes] = await Promise.all([
        fetchProjectDetailRequest(projectId, activeWorkspaceId),
        fetchProjectMembersRequest(projectId, activeWorkspaceId),
      ]);

      setProject(detailRes.project);
      setMembers(membersRes.members);
      populateForm(detailRes.project);

      if (detailRes.project.effectiveRole === 'lead') {
        try {
          const wsMembersRes = await fetchWorkspaceMembersRequest(detailRes.project.workspaceId);
          setWorkspaceMembers(wsMembersRes.members);
        } catch {
          setWorkspaceMembers([]);
        }
      } else {
        setWorkspaceMembers([]);
      }
    } catch (error) {
      setProject(null);
      setMembers([]);
      setPageError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load project details in this workspace.'
      );
    } finally {
      setLoading(false);
    }
  }, [projectId, activeWorkspaceId, populateForm]);

  useEffect(() => {
    setFeedbackMessage(null);
    setActionError(null);
    setConfirmArchive(false);
    void loadProjectData();
  }, [loadProjectData]);

  const isLead = project?.effectiveRole === 'lead';
  const hasExistingBugs = (project?.bugCounts.total ?? 0) > 0;

  const availableWorkspaceMembers = useMemo(() => {
    const existingIds = new Set(members.map((m) => m.userId));
    return workspaceMembers.filter((wm) => !existingIds.has(wm.userId));
  }, [members, workspaceMembers]);

  useEffect(() => {
    if (availableWorkspaceMembers.length === 0) {
      setSelectedUserId('');
      return;
    }
    const stillValid = availableWorkspaceMembers.some((m) => m.userId === selectedUserId);
    const nextOption = stillValid
      ? availableWorkspaceMembers.find((m) => m.userId === selectedUserId)!
      : availableWorkspaceMembers[0];
    setSelectedUserId(nextOption.userId);
    if (nextOption.role === 'viewer') {
      setSelectedRole('viewer');
    }
  }, [availableWorkspaceMembers, selectedUserId]);

  const selectedCandidate = useMemo(
    () => availableWorkspaceMembers.find((m) => m.userId === selectedUserId) ?? null,
    [availableWorkspaceMembers, selectedUserId]
  );

  const leadCount = useMemo(
    () => members.filter((m) => m.role === 'lead').length,
    [members]
  );

  const handleSaveProject = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!project || !isLead) return;

    setActionError(null);
    setFeedbackMessage(null);

    const trimmedName = editName.trim();
    const normalizedPrefix = editPrefix.trim().toUpperCase();

    if (trimmedName.length < 2 || !/[a-zA-Z0-9]/.test(trimmedName)) {
      setActionError('Project name must be at least 2 characters.');
      return;
    }
    if (!ISSUE_PREFIX_REGEX.test(normalizedPrefix)) {
      setActionError(
        'Issue prefix must be 2-10 uppercase characters starting with a letter.'
      );
      return;
    }

    setSavingProject(true);
    try {
      const response = await updateProjectRequest(
        project.id,
        {
          name: trimmedName,
          issuePrefix:
            !hasExistingBugs && normalizedPrefix !== project.issuePrefix
              ? normalizedPrefix
              : undefined,
          description: editDescription.trim() || null,
          repositorySlug: editRepo.trim() || null,
          environment: editEnv.trim() || 'production',
          healthStatus: editHealth,
        },
        activeWorkspaceId
      );

      setProject(response.project);
      populateForm(response.project);
      setFeedbackMessage('Project details updated successfully.');
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to update project details.'
      );
    } finally {
      setSavingProject(false);
    }
  };

  const handleAddMember = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!project || !isLead || !selectedUserId) return;

    setActionError(null);
    setFeedbackMessage(null);
    setAddingMember(true);

    try {
      const response = await addProjectMemberRequest(
        project.id,
        {
          userId: selectedUserId,
          role: selectedRole,
        },
        activeWorkspaceId
      );

      setFeedbackMessage(
        `${response.member.fullName} added to the project as ${response.member.role}.`
      );
      await loadProjectData();
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to add member to project.'
      );
    } finally {
      setAddingMember(false);
    }
  };

  const handleRoleChange = async (member: ProjectMemberSummary, nextRole: ProjectRole) => {
    if (!project || !isLead || member.role === nextRole) return;

    setActionError(null);
    setFeedbackMessage(null);
    setUpdatingMemberUserId(member.userId);

    try {
      const response = await updateProjectMemberRoleRequest(
        project.id,
        member.userId,
        { role: nextRole },
        activeWorkspaceId
      );
      setMembers((prev) =>
        prev.map((item) => (item.userId === member.userId ? response.member : item))
      );
      setFeedbackMessage(
        `Updated ${member.fullName}'s project role to ${response.member.role}.`
      );
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to update project member role.'
      );
    } finally {
      setUpdatingMemberUserId(null);
    }
  };

  const handleRemoveMember = async (member: ProjectMemberSummary) => {
    if (!project || !isLead) return;

    setActionError(null);
    setFeedbackMessage(null);
    setUpdatingMemberUserId(member.userId);

    try {
      await removeProjectMemberRequest(project.id, member.userId, activeWorkspaceId);
      setFeedbackMessage(
        `Removed ${member.fullName} from this project (workspace membership preserved).`
      );
      await loadProjectData();
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to remove project member.'
      );
    } finally {
      setUpdatingMemberUserId(null);
    }
  };

  const handleArchiveProject = async () => {
    if (!project || !isLead) return;

    setActionError(null);
    setArchiving(true);
    try {
      const response = await archiveProjectRequest(project.id, activeWorkspaceId);
      await refreshWorkspaces();
      navigate('/projects', {
        replace: true,
        state: {
          notice: `Project "${response.archivedProject.name}" (${response.archivedProject.issuePrefix}) archived.`,
        },
      });
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to archive project.'
      );
      setConfirmArchive(false);
    } finally {
      setArchiving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Link
          to="/projects"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Projects
        </Link>
        <GlassCard variant="glass" padding="lg">
          <div className="animate-pulse space-y-4">
            <div className="h-6 w-1/3 rounded bg-white/[0.08]" />
            <div className="h-4 w-2/3 rounded bg-white/[0.06]" />
            <div className="h-24 w-full rounded bg-white/[0.05]" />
          </div>
        </GlassCard>
      </div>
    );
  }

  if (pageError || !project) {
    return (
      <div className="space-y-6">
        <Link
          to="/projects"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Projects
        </Link>
        <GlassCard variant="glass" padding="lg">
          <div className="py-6 text-center">
            <AlertCircle className="mx-auto h-10 w-10 text-[#F87171]" />
            <h1 className="mt-3 text-lg font-semibold text-[#F8FAFC]">
              Project Unavailable
            </h1>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
              {pageError ?? 'This project could not be loaded in the active workspace.'}
            </p>
            <div className="mt-5">
              <Link to="/projects">
                <Button variant="primary" size="md">
                  Return to Projects
                </Button>
              </Link>
            </div>
          </div>
        </GlassCard>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/projects"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] transition-colors hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Projects
        </Link>

        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#3B82F6]/35 bg-[#3B82F6]/15 text-[#3B82F6]">
                <FolderKanban className="h-4 w-4" />
              </span>
              <span className="rounded-md border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-[#C4B5FD]">
                {project.issuePrefix}
              </span>
              <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">
                {project.name}
              </h1>
              <ProjectHealthBadge health={toDisplayHealth(project.healthStatus)} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[#A1AFC4]">
              <span className="rounded-md border border-white/[0.12] bg-white/[0.05] px-2 py-0.5">
                {project.environment}
              </span>
              {project.repositorySlug && (
                <span className="inline-flex items-center gap-1.5 font-mono">
                  <GitBranch className="h-3.5 w-3.5 text-[#8B5CF6]" />
                  {project.repositorySlug}
                </span>
              )}
              <span>Next issue: #{project.nextIssueNumber}</span>
              <Badge tone={ROLE_TONE[project.effectiveRole]}>
                Your role: {project.effectiveRole}
              </Badge>
            </div>
          </div>

          <Link to={`/bugs?projectId=${project.id}`}>
            <Button variant="primary" size="md">
              View Bug Reports
            </Button>
          </Link>
        </div>
      </div>

      {feedbackMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-4 py-3 text-sm text-[#34D399]"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedbackMessage}
          </span>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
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

      {/* Project Metrics Summary */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <GlassCard variant="glass" padding="md">
          <div className="text-xs text-[#A1AFC4]">Total Bugs</div>
          <div className="mt-1 text-xl font-semibold text-[#F8FAFC] tabular-nums">
            {project.bugCounts.total}
          </div>
        </GlassCard>
        <GlassCard variant="glass" padding="md">
          <div className="text-xs text-[#A1AFC4]">Open</div>
          <div className="mt-1 text-xl font-semibold text-[#F87171] tabular-nums">
            {project.bugCounts.open}
          </div>
        </GlassCard>
        <GlassCard variant="glass" padding="md">
          <div className="text-xs text-[#A1AFC4]">In Progress</div>
          <div className="mt-1 text-xl font-semibold text-[#8B5CF6] tabular-nums">
            {project.bugCounts.inProgress}
          </div>
        </GlassCard>
        <GlassCard variant="glass" padding="md">
          <div className="text-xs text-[#A1AFC4]">Resolved</div>
          <div className="mt-1 text-xl font-semibold text-[#34D399] tabular-nums">
            {project.bugCounts.resolved}
          </div>
        </GlassCard>
        <GlassCard variant="glass" padding="md">
          <div className="text-xs text-[#A1AFC4]">Members</div>
          <div className="mt-1 text-xl font-semibold text-[#22D3EE] tabular-nums">
            {members.length}
          </div>
        </GlassCard>
      </div>

      {/* Edit Project Details */}
      <GlassCard variant="glass" padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#F8FAFC]">Project Details</h2>
            <p className="mt-0.5 text-xs text-[#A1AFC4]">
              {isLead
                ? 'Update project configuration, repository metadata, and operational health.'
                : 'Read-only view. Only project leads and workspace admins can modify settings.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveProject} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="detail-proj-name"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Project name
              </label>
              <Input
                id="detail-proj-name"
                surface="solid"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                disabled={!isLead || savingProject}
                required
              />
            </div>

            <div>
              <label
                htmlFor="detail-proj-prefix"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Issue prefix {hasExistingBugs ? '(locked once bugs exist)' : ''}
              </label>
              <Input
                id="detail-proj-prefix"
                surface="solid"
                value={editPrefix}
                onChange={(e) => setEditPrefix(e.target.value.toUpperCase())}
                disabled={!isLead || savingProject || hasExistingBugs}
                maxLength={10}
              />
            </div>

            <div>
              <label
                htmlFor="detail-proj-repo"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Repository slug
              </label>
              <Input
                id="detail-proj-repo"
                surface="solid"
                value={editRepo}
                onChange={(e) => setEditRepo(e.target.value)}
                disabled={!isLead || savingProject}
                placeholder="org/repository"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="detail-proj-env"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Environment
                </label>
                <select
                  id="detail-proj-env"
                  value={editEnv}
                  onChange={(e) => setEditEnv(e.target.value)}
                  disabled={!isLead || savingProject}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40 disabled:opacity-60"
                >
                  <option value="production">production</option>
                  <option value="staging">staging</option>
                  <option value="development">development</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="detail-proj-health"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Health status
                </label>
                <select
                  id="detail-proj-health"
                  value={editHealth}
                  onChange={(e) => setEditHealth(e.target.value as ProjectHealthStatus)}
                  disabled={!isLead || savingProject}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40 disabled:opacity-60"
                >
                  <option value="healthy">Healthy</option>
                  <option value="attention">Attention</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor="detail-proj-desc"
              className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
            >
              Description
            </label>
            <Input
              id="detail-proj-desc"
              surface="solid"
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              disabled={!isLead || savingProject}
              placeholder="Project overview and ownership notes"
            />
          </div>

          {isLead && (
            <div className="flex justify-end">
              <Button type="submit" variant="primary" size="md" disabled={savingProject}>
                <Save className="h-4 w-4" />
                {savingProject ? 'Saving changes...' : 'Save Changes'}
              </Button>
            </div>
          )}
        </form>
      </GlassCard>

      {/* Project Members Management */}
      <GlassCard variant="glass" padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#22D3EE]" />
            <h2 className="text-base font-semibold text-[#F8FAFC]">Project Members</h2>
            <Badge tone="neutral">{members.length}</Badge>
          </div>
          <p className="text-xs text-[#A1AFC4]">
            Workspace viewers cannot be elevated above the project viewer role.
          </p>
        </div>

        {isLead && (
          <form
            onSubmit={handleAddMember}
            className="mt-4 rounded-xl border border-white/[0.10] bg-[#11182A]/75 p-4"
          >
            <div className="text-xs font-medium text-[#F8FAFC]">
              Add Workspace Member to Project
            </div>
            {availableWorkspaceMembers.length === 0 ? (
              <p className="mt-2 text-xs text-[#A1AFC4]">
                All active workspace members are already assigned to this project.
              </p>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_180px_auto]">
                <select
                  aria-label="Select workspace member to add"
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                  disabled={addingMember}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#151E33] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
                >
                  {availableWorkspaceMembers.map((option) => (
                    <option key={option.userId} value={option.userId}>
                      {option.fullName} ({option.email}) — ws:{option.role}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Project role for new member"
                  value={selectedRole}
                  onChange={(e) => setSelectedRole(e.target.value as ProjectRole)}
                  disabled={addingMember || selectedCandidate?.role === 'viewer'}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#151E33] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40 disabled:opacity-60"
                >
                  {PROJECT_ROLE_OPTIONS.map((roleOpt) => (
                    <option
                      key={roleOpt}
                      value={roleOpt}
                      disabled={selectedCandidate?.role === 'viewer' && roleOpt !== 'viewer'}
                    >
                      {roleOpt}
                    </option>
                  ))}
                </select>

                <Button type="submit" variant="primary" size="md" disabled={addingMember}>
                  <UserPlus className="h-4 w-4" />
                  {addingMember ? 'Adding...' : 'Add Member'}
                </Button>
              </div>
            )}
          </form>
        )}

        <div className="mt-4 divide-y divide-white/[0.08]">
          {members.length === 0 ? (
            <p className="py-6 text-center text-sm text-[#A1AFC4]">
              No explicit project members found.
            </p>
          ) : (
            members.map((member) => {
              const isOnlyLead = member.role === 'lead' && leadCount <= 1;
              const isBusy = updatingMemberUserId === member.userId;

              return (
                <div
                  key={member.userId}
                  className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[#F8FAFC] ring-1 ring-white/15"
                      style={{ backgroundColor: member.avatarColor ?? '#3B82F6' }}
                    >
                      {member.initials}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-[#F8FAFC]">
                          {member.fullName}
                        </span>
                        <Badge tone="neutral">ws: {member.workspaceRole}</Badge>
                      </div>
                      <div className="truncate text-xs text-[#718096]">{member.email}</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5">
                    {isLead ? (
                      <>
                        <select
                          aria-label={`Project role for ${member.fullName}`}
                          value={member.role}
                          disabled={isBusy || member.workspaceRole === 'viewer'}
                          onChange={(e) =>
                            void handleRoleChange(member, e.target.value as ProjectRole)
                          }
                          className="rounded-lg border border-white/[0.12] bg-[#11182A] px-2.5 py-1.5 text-xs text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40 disabled:opacity-60"
                        >
                          {PROJECT_ROLE_OPTIONS.map((roleOpt) => (
                            <option
                              key={roleOpt}
                              value={roleOpt}
                              disabled={
                                (member.workspaceRole === 'viewer' && roleOpt !== 'viewer') ||
                                (isOnlyLead && roleOpt !== 'lead')
                              }
                            >
                              {roleOpt}
                            </option>
                          ))}
                        </select>

                        <Button
                          variant="subtle"
                          size="sm"
                          disabled={isBusy || isOnlyLead}
                          title={
                            isOnlyLead
                              ? 'Assign another project lead before removing the final lead'
                              : `Remove ${member.fullName} from project`
                          }
                          aria-label={`Remove ${member.fullName}`}
                          onClick={() => void handleRemoveMember(member)}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                          Remove
                        </Button>
                      </>
                    ) : (
                      <Badge tone={ROLE_TONE[member.role]}>{member.role}</Badge>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </GlassCard>

      {/* Archive Project Danger Zone */}
      {isLead && (
        <GlassCard
          variant="glass"
          padding="lg"
          className="border-[#F87171]/25 bg-[#F87171]/[0.04]"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-[#F8FAFC]">Archive Project</h2>
              <p className="mt-1 text-xs text-[#A1AFC4]">
                Archiving hides this project from active views and locks edits while preserving all
                existing bug reports and audit history.
              </p>
            </div>

            {!confirmArchive ? (
              <Button
                variant="secondary"
                size="md"
                onClick={() => setConfirmArchive(true)}
                className="border-[#F87171]/40 text-[#F87171] hover:bg-[#F87171]/15"
              >
                <Archive className="h-4 w-4" />
                Archive Project
              </Button>
            ) : (
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="md"
                  onClick={() => setConfirmArchive(false)}
                  disabled={archiving}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => void handleArchiveProject()}
                  disabled={archiving}
                  className="bg-[#DC2626] border-[#EF4444] hover:bg-[#B91C1C]"
                >
                  <Archive className="h-4 w-4" />
                  {archiving ? 'Archiving...' : 'Confirm Archive'}
                </Button>
              </div>
            )}
          </div>
        </GlassCard>
      )}
    </div>
  );
};
