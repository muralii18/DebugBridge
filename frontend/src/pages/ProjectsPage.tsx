import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FolderKanban,
  GitBranch,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { ProjectHealthBadge } from '../components/StatusBadge';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { Input } from '../components/ui/Input';
import { useAuth } from '../context/AuthContext';
import {
  ApiError,
  createProjectRequest,
  fetchWorkspaceProjectsRequest,
} from '../services/api';
import { ProjectHealthStatus, ProjectRole, ProjectSummary } from '../types/project';

const ISSUE_PREFIX_REGEX = /^[A-Z][A-Z0-9]{1,9}$/;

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

export const ProjectsPage: React.FC = () => {
  const location = useLocation();
  const locationState = location.state as { notice?: string } | null;

  const { activeWorkspace, refreshWorkspaces } = useAuth();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [bannerMessage, setBannerMessage] = useState<string | null>(
    locationState?.notice ?? null
  );

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [name, setName] = useState('');
  const [issuePrefix, setIssuePrefix] = useState('');
  const [description, setDescription] = useState('');
  const [repositorySlug, setRepositorySlug] = useState('');
  const [environment, setEnvironment] = useState('production');
  const [healthStatus, setHealthStatus] = useState<ProjectHealthStatus>('healthy');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const canCreateProject =
    activeWorkspace?.role === 'owner' || activeWorkspace?.role === 'admin';

  const loadProjects = useCallback(async () => {
    if (!activeWorkspace) {
      setProjects([]);
      setLoadError(null);
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchWorkspaceProjectsRequest(activeWorkspace.id);
      setProjects(data.projects);
    } catch (error) {
      setLoadError(
        error instanceof ApiError ? error.message : 'Unable to load workspace projects.'
      );
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    setShowCreateForm(false);
    setFormError(null);
    setFieldErrors({});
    void loadProjects();
  }, [loadProjects]);

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return projects;
    }
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(q) ||
        project.issuePrefix.toLowerCase().includes(q) ||
        (project.repositorySlug?.toLowerCase().includes(q) ?? false) ||
        (project.description?.toLowerCase().includes(q) ?? false)
    );
  }, [projects, searchQuery]);

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace || !canCreateProject) {
      return;
    }

    setFormError(null);
    setFieldErrors({});

    const nextFieldErrors: Record<string, string> = {};
    const trimmedName = name.trim();
    const normalizedPrefix = issuePrefix.trim().toUpperCase();

    if (trimmedName.length < 2 || !/[a-zA-Z0-9]/.test(trimmedName)) {
      nextFieldErrors.name = 'Project name must be at least 2 characters.';
    }
    if (normalizedPrefix && !ISSUE_PREFIX_REGEX.test(normalizedPrefix)) {
      nextFieldErrors.issuePrefix =
        'Issue prefix must be 2-10 uppercase characters starting with a letter.';
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setFormError('Please review the highlighted project fields.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await createProjectRequest(activeWorkspace.id, {
        name: trimmedName,
        issuePrefix: normalizedPrefix || undefined,
        description: description.trim() || undefined,
        repositorySlug: repositorySlug.trim() || undefined,
        environment: environment.trim() || 'production',
        healthStatus,
      });

      setName('');
      setIssuePrefix('');
      setDescription('');
      setRepositorySlug('');
      setEnvironment('production');
      setHealthStatus('healthy');
      setShowCreateForm(false);
      setBannerMessage(
        `Project "${response.project.name}" (${response.project.issuePrefix}) created.`
      );

      await Promise.all([loadProjects(), refreshWorkspaces()]);
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
        if (error.errors) {
          const mapped: Record<string, string> = {};
          for (const detail of error.errors) {
            mapped[detail.field] = detail.message;
          }
          setFieldErrors(mapped);
        }
      } else {
        setFormError('Unable to create project.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!activeWorkspace) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#3B82F6]/35 bg-[#3B82F6]/15 text-[#3B82F6]">
            <FolderKanban className="h-4 w-4" />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Projects</h1>
        </div>

        <GlassCard variant="glass" padding="lg">
          <div className="py-6 text-center">
            <Layers className="mx-auto h-10 w-10 text-[#8B5CF6]" />
            <h2 className="mt-3 text-base font-semibold text-[#F8FAFC]">
              No active workspace selected
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
              Projects live inside a workspace. Create or select a workspace first to organize
              repositories, issue prefixes, and project teams.
            </p>
            <div className="mt-5">
              <Link to="/workspaces?create=1">
                <Button variant="primary" size="md">
                  <Plus className="h-4 w-4" />
                  Create Workspace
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
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#3B82F6]/35 bg-[#3B82F6]/15 text-[#3B82F6]">
              <FolderKanban className="h-4 w-4" />
            </span>
            <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Projects</h1>
            <Badge tone="blue">{activeWorkspace.name}</Badge>
          </div>
          <p className="mt-1.5 text-sm text-[#A1AFC4]">
            Manage tracked repositories, issue prefixes, health status, and project roles in{' '}
            <span className="font-medium text-[#F8FAFC]">{activeWorkspace.name}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="secondary"
            size="md"
            onClick={() => void loadProjects()}
            disabled={loading}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {canCreateProject ? (
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                setBannerMessage(null);
                setFormError(null);
                setShowCreateForm((prev) => !prev);
              }}
            >
              <Plus className="h-4 w-4" />
              {showCreateForm ? 'Close Form' : 'New Project'}
            </Button>
          ) : (
            <Badge tone="neutral">Role: {activeWorkspace.role} (read/member access)</Badge>
          )}
        </div>
      </div>

      {bannerMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-4 py-3 text-sm text-[#34D399]"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {bannerMessage}
          </span>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="text-xs font-medium text-[#34D399]/80 hover:text-[#34D399]"
          >
            Dismiss
          </button>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-sm text-[#F87171]"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {loadError}
          </span>
          <Button variant="secondary" size="sm" onClick={() => void loadProjects()}>
            Retry
          </Button>
        </div>
      )}

      {showCreateForm && canCreateProject && (
        <GlassCard variant="elevated" padding="lg">
          <h2 className="text-base font-semibold text-[#F8FAFC]">
            Create Project in {activeWorkspace.name}
          </h2>
          <p className="mt-1 text-xs text-[#A1AFC4]">
            You will automatically be assigned as the initial project lead. Issue prefixes must be
            unique within the workspace.
          </p>

          <form onSubmit={handleCreateSubmit} className="mt-4 space-y-4">
            {formError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="proj-name"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Project name *
                </label>
                <Input
                  id="proj-name"
                  surface="solid"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="API Gateway Service"
                  required
                />
                {fieldErrors.name && (
                  <p className="mt-1 text-xs text-[#F87171]">{fieldErrors.name}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="proj-prefix"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Issue prefix (optional, auto-generated if blank)
                </label>
                <Input
                  id="proj-prefix"
                  surface="solid"
                  value={issuePrefix}
                  onChange={(e) => setIssuePrefix(e.target.value.toUpperCase())}
                  placeholder="API"
                  maxLength={10}
                />
                {fieldErrors.issuePrefix && (
                  <p className="mt-1 text-xs text-[#F87171]">{fieldErrors.issuePrefix}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="proj-repo"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Repository slug
                </label>
                <Input
                  id="proj-repo"
                  surface="solid"
                  value={repositorySlug}
                  onChange={(e) => setRepositorySlug(e.target.value)}
                  placeholder="debugbridge/api-gateway"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="proj-env"
                    className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                  >
                    Environment
                  </label>
                  <select
                    id="proj-env"
                    value={environment}
                    onChange={(e) => setEnvironment(e.target.value)}
                    className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
                  >
                    <option value="production">production</option>
                    <option value="staging">staging</option>
                    <option value="development">development</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="proj-health"
                    className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                  >
                    Initial health
                  </label>
                  <select
                    id="proj-health"
                    value={healthStatus}
                    onChange={(e) => setHealthStatus(e.target.value as ProjectHealthStatus)}
                    className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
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
                htmlFor="proj-desc"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Description
              </label>
              <Input
                id="proj-desc"
                surface="solid"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Core service scope, SLAs, or repository notes..."
                maxLength={500}
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <Button
                variant="ghost"
                size="md"
                onClick={() => setShowCreateForm(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="md" disabled={submitting}>
                {submitting ? 'Creating project...' : 'Create Project'}
              </Button>
            </div>
          </form>
        </GlassCard>
      )}

      {projects.length > 0 && (
        <div className="max-w-sm">
          <Input
            icon={Search}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter projects by name, prefix, or repo..."
            aria-label="Filter projects"
          />
        </div>
      )}

      {loading && projects.length === 0 ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {[1, 2].map((skeleton) => (
            <GlassCard key={skeleton} variant="glass" padding="lg">
              <div className="animate-pulse space-y-3">
                <div className="h-5 w-1/2 rounded bg-white/[0.08]" />
                <div className="h-3.5 w-3/4 rounded bg-white/[0.06]" />
                <div className="h-2 w-full rounded bg-white/[0.06]" />
              </div>
            </GlassCard>
          ))}
        </div>
      ) : filteredProjects.length === 0 ? (
        <GlassCard variant="glass" padding="lg">
          <div className="py-8 text-center">
            <FolderKanban className="mx-auto h-10 w-10 text-[#3B82F6]" />
            <h2 className="mt-3 text-base font-semibold text-[#F8FAFC]">
              {projects.length === 0
                ? 'No projects in this workspace yet'
                : 'No projects match your filter'}
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
              {projects.length === 0
                ? canCreateProject
                  ? 'Create your first project to establish an issue prefix and assign team members.'
                  : 'Ask a workspace owner or admin to create a project and add you as a member.'
                : 'Try adjusting your search query to locate a matching project.'}
            </p>
            {projects.length === 0 && canCreateProject && !showCreateForm && (
              <div className="mt-5">
                <Button variant="primary" size="md" onClick={() => setShowCreateForm(true)}>
                  <Plus className="h-4 w-4" />
                  Create First Project
                </Button>
              </div>
            )}
          </div>
        </GlassCard>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {filteredProjects.map((project) => {
            const total = project.bugCounts.total;
            const resolutionRate =
              total > 0 ? Math.round((project.bugCounts.resolved / total) * 100) : 0;

            return (
              <GlassCard
                key={project.id}
                variant="glass"
                interactive
                padding="lg"
                className="group flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#C4B5FD]">
                          {project.issuePrefix}
                        </span>
                        <Link
                          to={`/projects/${project.id}`}
                          className="text-base font-semibold text-[#F8FAFC] transition-colors group-hover:text-[#C4B5FD]"
                        >
                          {project.name}
                        </Link>
                        <span className="rounded-md border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 text-[11px] font-medium text-[#A1AFC4]">
                          {project.environment}
                        </span>
                      </div>
                      {project.repositorySlug && (
                        <div className="mt-1.5 flex items-center gap-1.5 font-mono text-xs text-[#718096]">
                          <GitBranch className="h-3.5 w-3.5 text-[#8B5CF6]" />
                          <span className="truncate">{project.repositorySlug}</span>
                        </div>
                      )}
                    </div>
                    <ProjectHealthBadge health={toDisplayHealth(project.healthStatus)} />
                  </div>

                  {project.description && (
                    <p className="mt-3.5 text-sm leading-relaxed text-[#A1AFC4]">
                      {project.description}
                    </p>
                  )}

                  <div className="mt-5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#A1AFC4]">Resolution progress</span>
                      <span className="font-semibold text-[#F8FAFC] tabular-nums">
                        {total > 0
                          ? `${resolutionRate}% (${project.bugCounts.resolved}/${total})`
                          : 'No bugs tracked yet'}
                      </span>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#8B5CF6] via-[#3B82F6] to-[#22D3EE]"
                        style={{ width: `${resolutionRate}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.10] pt-4">
                  <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
                    <span className="text-[#A1AFC4]">
                      <strong className="font-semibold text-[#F87171]">
                        {project.bugCounts.open}
                      </strong>{' '}
                      open
                    </span>
                    <span className="text-[#A1AFC4]">
                      <strong className="font-semibold text-[#8B5CF6]">
                        {project.bugCounts.inProgress}
                      </strong>{' '}
                      in progress
                    </span>
                    <span className="inline-flex items-center gap-1 text-[#A1AFC4]">
                      <Users className="h-3.5 w-3.5 text-[#22D3EE]" />
                      <strong className="font-semibold text-[#F8FAFC]">
                        {project.memberCount}
                      </strong>
                    </span>
                    <Badge tone={ROLE_TONE[project.effectiveRole]}>
                      {project.effectiveRole}
                    </Badge>
                  </div>

                  <Link
                    to={`/projects/${project.id}`}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#C4B5FD] transition-colors hover:text-[#F8FAFC]"
                  >
                    Manage Project
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </GlassCard>
            );
          })}
        </div>
      )}
    </div>
  );
};
