import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  Bug,
  CheckCircle2,
  Clock,
  FolderKanban,
  Layers,
  Plus,
} from 'lucide-react';
import { StreamAnalyticsSection } from '../components/analytics/StreamAnalyticsSection';
import { SystemHealthCard } from '../components/SystemHealthCard';
import { Badge, BadgeTone } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { useAuth } from '../context/AuthContext';
import { useHealthStatus } from '../hooks/useHealthStatus';
import {
  ApiError,
  fetchProjectBugsRequest,
  fetchWorkspaceProjectsRequest,
} from '../services/api';
import { BugSeverity, BugStatus, BugSummary } from '../types/bug';
import { ProjectSummary } from '../types/project';

const SEVERITY_TONE: Record<BugSeverity, BadgeTone> = {
  critical: 'error',
  high: 'warning',
  medium: 'cyan',
  low: 'neutral',
};

const STATUS_TONE: Record<BugStatus, BadgeTone> = {
  open: 'error',
  in_progress: 'warning',
  resolved: 'success',
  closed: 'neutral',
};

const STATUS_LABEL: Record<BugStatus, string> = {
  open: 'Open',
  in_progress: 'In Progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

export const DashboardPage: React.FC = () => {
  const { user, activeWorkspace, activeWorkspaceId } = useAuth();
  const healthState = useHealthStatus();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [recentBugs, setRecentBugs] = useState<BugSummary[]>([]);
  const [loadingWorkspaceData, setLoadingWorkspaceData] = useState(false);
  const [workspaceDataError, setWorkspaceDataError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeWorkspaceId) {
      setProjects([]);
      setRecentBugs([]);
      setWorkspaceDataError(null);
      setLoadingWorkspaceData(false);
      return;
    }

    let cancelled = false;
    setLoadingWorkspaceData(true);
    setWorkspaceDataError(null);

    const loadDashboardData = async () => {
      try {
        const projectsRes = await fetchWorkspaceProjectsRequest(activeWorkspaceId);
        if (cancelled) return;

        const loadedProjects = projectsRes.projects;
        setProjects(loadedProjects);

        if (loadedProjects.length === 0) {
          setRecentBugs([]);
          return;
        }

        const bugLists = await Promise.all(
          loadedProjects.slice(0, 6).map((proj) =>
            fetchProjectBugsRequest(proj.id, activeWorkspaceId, {
              page: 1,
              limit: 5,
            }).catch(() => ({ bugs: [] as BugSummary[] }))
          )
        );
        if (cancelled) return;

        const merged = bugLists
          .flatMap((res) => res.bugs)
          .sort(
            (a, b) =>
              new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          )
          .slice(0, 8);

        setRecentBugs(merged);
      } catch (err) {
        if (!cancelled) {
          setWorkspaceDataError(
            err instanceof ApiError
              ? err.message
              : 'Unable to load workspace metrics and recent issues.'
          );
          setProjects([]);
          setRecentBugs([]);
        }
      } finally {
        if (!cancelled) {
          setLoadingWorkspaceData(false);
        }
      }
    };

    void loadDashboardData();

    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId]);

  const workspaceTotals = useMemo(() => {
    return projects.reduce(
      (acc, proj) => ({
        total: acc.total + proj.bugCounts.total,
        open: acc.open + proj.bugCounts.open,
        inProgress: acc.inProgress + proj.bugCounts.inProgress,
        resolved: acc.resolved + proj.bugCounts.resolved,
        critical: acc.critical + proj.bugCounts.critical,
      }),
      { total: 0, open: 0, inProgress: 0, resolved: 0, critical: 0 }
    );
  }, [projects]);

  const firstName = user?.fullName?.trim().split(/\s+/)[0] || 'Developer';

  return (
    <div className="space-y-6" data-testid="dashboard-page">
      {/* Welcome Banner */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-[#8B5CF6]">
            Engineering Command Center
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#F8FAFC] sm:text-3xl">
            Welcome back, {firstName}
          </h1>
          <p className="mt-1 text-sm text-[#A1AFC4]">
            {activeWorkspace
              ? `Live workspace telemetry, active projects, and bug reports for ${activeWorkspace.name}.`
              : 'Create or select an active workspace to begin tracking projects and bugs.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link to="/projects">
            <Button variant="secondary" size="sm">
              <FolderKanban className="h-3.5 w-3.5" />
              Manage Projects
            </Button>
          </Link>
          <Link to="/bugs">
            <Button variant="primary" size="sm">
              <Plus className="h-3.5 w-3.5" />
              Report Bug
            </Button>
          </Link>
        </div>
      </div>

      {/* Real Database Error Banner */}
      {workspaceDataError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-xs text-[#F87171]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{workspaceDataError}</span>
        </div>
      )}

      {/* Database-Backed Workspace KPI Cards */}
      <div
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
        data-testid="dashboard-kpi-grid"
      >
        <GlassCard variant="glass" padding="md">
          <div className="flex items-center justify-between text-xs font-medium text-[#A1AFC4]">
            <span>Total Bugs</span>
            <Bug className="h-4 w-4 text-[#8B5CF6]" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-[#F8FAFC] tabular-nums">
            {loadingWorkspaceData ? '—' : workspaceTotals.total}
          </div>
          <p className="mt-1 text-xs text-[#718096]">
            {projects.length} active project{projects.length === 1 ? '' : 's'} in workspace
          </p>
        </GlassCard>

        <GlassCard variant="glass" padding="md">
          <div className="flex items-center justify-between text-xs font-medium text-[#A1AFC4]">
            <span>Open Bugs</span>
            <AlertCircle className="h-4 w-4 text-[#F87171]" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-[#F87171] tabular-nums">
            {loadingWorkspaceData ? '—' : workspaceTotals.open}
          </div>
          <p className="mt-1 text-xs text-[#718096]">
            {workspaceTotals.critical} open critical severity
          </p>
        </GlassCard>

        <GlassCard variant="glass" padding="md">
          <div className="flex items-center justify-between text-xs font-medium text-[#A1AFC4]">
            <span>In Progress</span>
            <Clock className="h-4 w-4 text-[#FBBF24]" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-[#FBBF24] tabular-nums">
            {loadingWorkspaceData ? '—' : workspaceTotals.inProgress}
          </div>
          <p className="mt-1 text-xs text-[#718096]">Actively under investigation</p>
        </GlassCard>

        <GlassCard variant="glass" padding="md">
          <div className="flex items-center justify-between text-xs font-medium text-[#A1AFC4]">
            <span>Resolved</span>
            <CheckCircle2 className="h-4 w-4 text-[#34D399]" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-[#34D399] tabular-nums">
            {loadingWorkspaceData ? '—' : workspaceTotals.resolved}
          </div>
          <p className="mt-1 text-xs text-[#718096]">Verified fixed in workspace</p>
        </GlassCard>
      </div>

      {/* Real-Time Stream Processing Analytics (1-Minute Tumbling Windows) */}
      <StreamAnalyticsSection
        workspaceId={activeWorkspaceId}
        workspaceName={activeWorkspace?.name ?? null}
      />

      {/* Recent Bug Reports + System Health */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <GlassCard variant="glass" padding="md" data-testid="dashboard-recent-bugs-card">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#A1AFC4]">
                  Issue Queue
                </p>
                <h2 className="mt-1 text-base font-semibold tracking-tight text-[#F8FAFC]">
                  Recent Bug Reports
                </h2>
              </div>
              <Link
                to="/bugs"
                className="inline-flex items-center gap-1 text-xs font-medium text-[#22D3EE] hover:underline"
              >
                View all bugs
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {!activeWorkspaceId ? (
              <div
                data-testid="dashboard-no-workspace"
                className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-8 text-center text-xs text-[#A1AFC4]"
              >
                Select or create a workspace in Settings to track bug reports.
              </div>
            ) : loadingWorkspaceData ? (
              <div className="space-y-2.5">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-11 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.03]"
                  />
                ))}
              </div>
            ) : recentBugs.length === 0 ? (
              <div
                data-testid="dashboard-empty-bugs"
                className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-8 text-center"
              >
                <Bug className="mx-auto h-7 w-7 text-[#718096]" />
                <p className="mt-2 text-sm font-medium text-[#F8FAFC]">
                  No bug reports in this workspace yet
                </p>
                <p className="mt-1 text-xs text-[#A1AFC4]">
                  Log your first issue inside an active project to start tracking regressions.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/[0.08] text-[11px] uppercase tracking-wider text-[#718096]">
                      <th className="py-2.5 pr-3 font-medium">Issue</th>
                      <th className="py-2.5 pr-3 font-medium">Project</th>
                      <th className="py-2.5 pr-3 font-medium">Severity</th>
                      <th className="py-2.5 pr-3 font-medium">Status</th>
                      <th className="py-2.5 font-medium text-right">Logged</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {recentBugs.map((bug) => (
                      <tr
                        key={bug.id}
                        className="transition-colors hover:bg-white/[0.03]"
                      >
                        <td className="py-2.5 pr-3">
                          <Link
                            to={`/bugs/${bug.id}`}
                            className="group flex flex-col gap-0.5"
                          >
                            <span className="font-mono text-[11px] text-[#22D3EE]">
                              {bug.issueKey}
                            </span>
                            <span className="line-clamp-1 font-medium text-[#F8FAFC] group-hover:text-[#8B5CF6]">
                              {bug.title}
                            </span>
                          </Link>
                        </td>
                        <td className="py-2.5 pr-3 text-[#A1AFC4]">{bug.projectName}</td>
                        <td className="py-2.5 pr-3">
                          <Badge tone={SEVERITY_TONE[bug.severity]}>
                            {bug.severity}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-3">
                          <Badge tone={STATUS_TONE[bug.status]}>
                            {STATUS_LABEL[bug.status]}
                          </Badge>
                        </td>
                        <td className="py-2.5 text-right text-[#718096] tabular-nums">
                          {new Date(bug.createdAt).toLocaleDateString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlassCard>
        </div>

        <div>
          <SystemHealthCard healthState={healthState} />
        </div>
      </div>

      {/* Real Active Workspace Projects */}
      <GlassCard variant="glass" padding="md" data-testid="dashboard-projects-section">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#A1AFC4]">
              Workspace Portfolio
            </p>
            <h2 className="mt-1 text-base font-semibold tracking-tight text-[#F8FAFC]">
              Active Projects
            </h2>
          </div>
          <Link
            to="/projects"
            className="inline-flex items-center gap-1 text-xs font-medium text-[#22D3EE] hover:underline"
          >
            All projects
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {!activeWorkspaceId ? (
          <div className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-7 text-center text-xs text-[#A1AFC4]">
            No active workspace selected.
          </div>
        ) : loadingWorkspaceData ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div
                key={idx}
                className="h-32 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.03]"
              />
            ))}
          </div>
        ) : projects.length === 0 ? (
          <div
            data-testid="dashboard-empty-projects"
            className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-8 text-center"
          >
            <Layers className="mx-auto h-7 w-7 text-[#718096]" />
            <p className="mt-2 text-sm font-medium text-[#F8FAFC]">
              No active projects in this workspace yet
            </p>
            <p className="mt-1 text-xs text-[#A1AFC4]">
              Create a project to organize issues, triage workflows, and debugging rooms.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {projects.slice(0, 6).map((proj) => (
              <Link
                key={proj.id}
                to={`/projects/${proj.id}`}
                className="group block rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-4 transition-all hover:border-[#8B5CF6]/50 hover:bg-[#151E33]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-[11px] font-medium text-[#22D3EE]">
                      {proj.issuePrefix}
                    </span>
                    <h3 className="mt-0.5 text-sm font-semibold text-[#F8FAFC] group-hover:text-[#8B5CF6]">
                      {proj.name}
                    </h3>
                  </div>
                  <Badge tone="neutral">{proj.environment ?? 'production'}</Badge>
                </div>

                {proj.description && (
                  <p className="mt-2 line-clamp-2 text-xs text-[#A1AFC4]">
                    {proj.description}
                  </p>
                )}

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-3 text-[11px] text-[#A1AFC4] tabular-nums">
                  <span>{proj.bugCounts.total} bugs</span>
                  <div className="flex items-center gap-2">
                    <span className="text-[#F87171]">{proj.bugCounts.open} open</span>
                    <span className="text-[#34D399]">
                      {proj.bugCounts.resolved} resolved
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </GlassCard>
    </div>
  );
};
