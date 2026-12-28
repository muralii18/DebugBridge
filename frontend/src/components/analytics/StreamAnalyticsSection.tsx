import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Bug,
  CheckCircle2,
  Clock,
  FolderKanban,
  MessageSquare,
  Play,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ApiError,
  fetchWorkspaceAnalyticsRequest,
  fetchWorkspaceProjectsRequest,
} from '../../services/api';
import {
  AnalyticsRange,
  AnalyticsWorkerFreshness,
  StreamAnalyticsData,
  WorkerFreshnessStatus,
} from '../../types/analytics';
import { ProjectSummary } from '../../types/project';
import { Badge, BadgeTone } from '../ui/Badge';
import { Button } from '../ui/Button';
import { GlassCard } from '../ui/GlassCard';

interface StreamAnalyticsSectionProps {
  workspaceId: string | null;
  workspaceName?: string | null;
  autoRefreshIntervalMs?: number;
}

const DEFAULT_AUTO_REFRESH_INTERVAL_MS = 30_000;

const RANGE_OPTIONS: Array<{ value: AnalyticsRange; label: string }> = [
  { value: '15m', label: 'Last 15 minutes' },
  { value: '1h', label: 'Last 1 hour' },
  { value: '24h', label: 'Last 24 hours' },
];

const FRESHNESS_META: Record<
  WorkerFreshnessStatus,
  { label: string; tone: BadgeTone }
> = {
  healthy: { label: 'Live · Worker Synced', tone: 'success' },
  lagging: { label: 'Worker Lagging', tone: 'warning' },
  stale: { label: 'Worker Stale', tone: 'warning' },
  not_started: { label: 'Worker Not Started', tone: 'neutral' },
  error: { label: 'Worker Error', tone: 'error' },
};

const formatMinuteLabel = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

const formatFullWindowLabel = (startIso: string, endIso: string): string => {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return startIso;
  return `${start.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })} – ${end.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })}`;
};

const formatFreshnessDetail = (freshness: AnalyticsWorkerFreshness): string => {
  if (freshness.status === 'error' && freshness.lastError) {
    return `Last worker error: ${freshness.lastError}`;
  }
  if (freshness.status === 'not_started') {
    return freshness.pendingEvents > 0
      ? `${freshness.pendingEvents} event(s) waiting for analytics worker to start.`
      : 'Analytics worker has not completed a polling run yet.';
  }
  if (freshness.pendingEvents > 0) {
    return `${freshness.pendingEvents} unprocessed event(s) queued${
      freshness.lagSeconds !== null ? ` (~${freshness.lagSeconds}s lag)` : ''
    }.`;
  }
  if (freshness.lastSuccessfulRunAt) {
    return `Last worker sync: ${new Date(freshness.lastSuccessfulRunAt).toLocaleTimeString()}`;
  }
  return 'Synced with PostgreSQL event stream.';
};

export const StreamAnalyticsSection: React.FC<StreamAnalyticsSectionProps> = ({
  workspaceId,
  workspaceName,
  autoRefreshIntervalMs = DEFAULT_AUTO_REFRESH_INTERVAL_MS,
}) => {
  const [range, setRange] = useState<AnalyticsRange>('1h');
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [analytics, setAnalytics] = useState<StreamAnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const activeControllerRef = useRef<AbortController | null>(null);
  const analyticsRef = useRef<StreamAnalyticsData | null>(null);
  analyticsRef.current = analytics;

  useEffect(() => {
    setSelectedProjectId('');
    setProjects([]);
    setAnalytics(null);
    setError(null);
    setAuthExpired(false);
    setLastRefreshedAt(null);

    if (!workspaceId) return;

    let cancelled = false;
    void fetchWorkspaceProjectsRequest(workspaceId)
      .then((res) => {
        if (!cancelled) {
          setProjects(res.projects);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProjects([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const loadAnalytics = useCallback(
    async (mode: 'initial' | 'manual' | 'auto') => {
      if (!workspaceId) {
        activeControllerRef.current?.abort();
        inFlightRef.current = false;
        setAnalytics(null);
        setLoading(false);
        setRefreshing(false);
        setError(null);
        return;
      }

      // Prevent overlapping requests during automatic 30s background polls
      if (mode === 'auto' && (inFlightRef.current || authExpired)) {
        return;
      }

      if (mode !== 'auto') {
        activeControllerRef.current?.abort();
      }

      const controller = new AbortController();
      activeControllerRef.current = controller;
      inFlightRef.current = true;

      if (!analyticsRef.current && mode === 'initial') {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      if (mode !== 'auto') {
        setError(null);
        setAuthExpired(false);
      }

      try {
        const res = await fetchWorkspaceAnalyticsRequest(
          workspaceId,
          {
            range,
            projectId: selectedProjectId || undefined,
          },
          controller.signal
        );
        if (!controller.signal.aborted && activeControllerRef.current === controller) {
          setAnalytics(res.analytics);
          setError(null);
          setAuthExpired(false);
          setLastRefreshedAt(new Date().toISOString());
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (!controller.signal.aborted && activeControllerRef.current === controller) {
          if (err instanceof ApiError && err.statusCode === 401) {
            setAuthExpired(true);
            setError('Session expired. Please sign in again to resume live analytics.');
          } else {
            setError(
              err instanceof ApiError
                ? err.message
                : 'Unable to load stream processing analytics.'
            );
          }
        }
      } finally {
        if (activeControllerRef.current === controller) {
          inFlightRef.current = false;
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [workspaceId, range, selectedProjectId, authExpired]
  );

  // Fetch immediately on workspace/range/project change and abort cleanly on unmount
  useEffect(() => {
    void loadAnalytics('initial');
    return () => {
      activeControllerRef.current?.abort();
      inFlightRef.current = false;
    };
  }, [workspaceId, range, selectedProjectId]);

  // Automatic 30-second refresh loop with timer + request cleanup on unmount
  useEffect(() => {
    if (!workspaceId || authExpired || autoRefreshIntervalMs <= 0) {
      return;
    }

    const timerId = window.setInterval(() => {
      void loadAnalytics('auto');
    }, autoRefreshIntervalMs);

    return () => {
      window.clearInterval(timerId);
    };
  }, [workspaceId, authExpired, autoRefreshIntervalMs, loadAnalytics]);

  const chartSeries = useMemo(() => {
    if (!analytics) return [];
    return analytics.series.map((point) => ({
      ...point,
      timeLabel: formatMinuteLabel(point.windowStart),
      windowLabel: formatFullWindowLabel(point.windowStart, point.windowEnd),
    }));
  }, [analytics]);

  const hasAnyWindowActivity = useMemo(() => {
    if (!analytics) return false;
    const s = analytics.summary;
    return (
      s.bugsCreated +
        s.bugsResolved +
        s.bugsReopened +
        s.statusChanges +
        s.severityChanges +
        s.priorityChanges +
        s.assigneeChanges +
        s.collaborationActivity +
        s.reproductionExecutions >
      0
    );
  }, [analytics]);

  if (!workspaceId) {
    return (
      <GlassCard variant="glass" padding="lg" data-testid="stream-analytics-section">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-[#8B5CF6]" />
          <h2 className="text-base font-semibold text-[#F8FAFC]">
            Real-Time Stream Processing Analytics
          </h2>
          <Badge tone="neutral">1-Minute Tumbling Windows</Badge>
        </div>
        <p className="mt-2 text-xs text-[#A1AFC4]">
          Select or create an active workspace to inspect live 1-minute bug lifecycle,
          collaboration, and automated reproduction metrics.
        </p>
      </GlassCard>
    );
  }

  const summary = analytics?.summary;
  const freshness = analytics?.freshness;
  const freshnessMeta = freshness
    ? FRESHNESS_META[freshness.status]
    : FRESHNESS_META.not_started;

  return (
    <section
      aria-label="Real-Time Stream Processing Analytics"
      data-testid="stream-analytics-section"
      className="space-y-4"
    >
      {/* Header & Controls */}
      <GlassCard variant="glass" padding="lg">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Activity className="h-4 w-4 text-[#8B5CF6]" />
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                Stream Processing Analytics
              </h2>
              <Badge tone="violet">1m Tumbling Windows</Badge>
              {freshness && (
                <Badge
                  tone={freshnessMeta.tone}
                  dot
                  data-testid="analytics-freshness-badge"
                >
                  {freshnessMeta.label}
                </Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-[#A1AFC4]">
              Continuous 1-minute UTC event-time aggregations from PostgreSQL activity streams
              {workspaceName ? ` for ${workspaceName}` : ''}.
            </p>
            {freshness && (
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#718096]">
                <span data-testid="analytics-freshness-detail">
                  {formatFreshnessDetail(freshness)}
                </span>
                <span data-testid="analytics-last-refreshed">
                  {lastRefreshedAt
                    ? `Last refreshed: ${new Date(lastRefreshedAt).toLocaleTimeString()} · Auto 30s`
                    : 'Auto refresh: every 30s'}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Time Range Pills */}
            <div
              role="group"
              aria-label="Analytics time range"
              className="inline-flex rounded-xl border border-white/[0.12] bg-[#11182A]/90 p-1"
            >
              {RANGE_OPTIONS.map((opt) => {
                const active = range === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    data-testid={`analytics-range-${opt.value}`}
                    onClick={() => setRange(opt.value)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${
                      active
                        ? 'bg-[#8B5CF6] text-[#F8FAFC] shadow-violet-glow'
                        : 'text-[#A1AFC4] hover:text-[#F8FAFC]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Project Filter */}
            <div className="flex items-center gap-1.5">
              <label htmlFor="analytics-project-filter" className="sr-only">
                Filter analytics by project
              </label>
              <FolderKanban className="h-3.5 w-3.5 text-[#718096]" />
              <select
                id="analytics-project-filter"
                data-testid="analytics-project-filter"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-1.5 text-xs text-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
              >
                <option value="">All active projects</option>
                {projects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name} ({proj.issuePrefix})
                  </option>
                ))}
              </select>
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading || refreshing}
              data-testid="analytics-refresh-btn"
              onClick={() => void loadAnalytics('manual')}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading || refreshing ? 'animate-spin' : ''}`}
              />
              Refresh
            </Button>
          </div>
        </div>

        {/* Loading State */}
        {loading && !analytics && (
          <div
            data-testid="analytics-loading"
            className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
          >
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="h-24 animate-pulse rounded-xl border border-white/[0.08] bg-white/[0.04]"
              />
            ))}
          </div>
        )}

        {/* API Error / Auth Expiry Banner */}
        {!loading && error && (
          <div
            role="alert"
            data-testid="analytics-error"
            className="mt-5 flex flex-col gap-3 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-xs text-[#F87171] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadAnalytics('manual')}
            >
              Retry
            </Button>
          </div>
        )}

        {/* KPI Grid & Charts */}
        {analytics && summary && (!error || authExpired === false) && (
          <div className="mt-5 space-y-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              <div
                data-testid="analytics-kpi-created"
                className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-[#A1AFC4]">
                  <span>Bugs Created</span>
                  <Bug className="h-3.5 w-3.5 text-[#8B5CF6]" />
                </div>
                <div className="mt-2 text-2xl font-semibold text-[#F8FAFC] tabular-nums">
                  {summary.bugsCreated}
                </div>
                <div
                  data-testid="analytics-created-severity-breakdown"
                  className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] tabular-nums"
                >
                  <span data-testid="analytics-severity-critical" className="text-[#F87171]">
                    Critical: {summary.bugsCreatedCritical}
                  </span>
                  <span data-testid="analytics-severity-high" className="text-[#FBBF24]">
                    High: {summary.bugsCreatedHigh}
                  </span>
                  <span data-testid="analytics-severity-medium" className="text-[#22D3EE]">
                    Medium: {summary.bugsCreatedMedium}
                  </span>
                  <span data-testid="analytics-severity-low" className="text-[#A1AFC4]">
                    Low: {summary.bugsCreatedLow}
                  </span>
                </div>
              </div>

              <div
                data-testid="analytics-kpi-resolved"
                className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-[#A1AFC4]">
                  <span>Bugs Resolved</span>
                  <CheckCircle2 className="h-3.5 w-3.5 text-[#34D399]" />
                </div>
                <div className="mt-2 text-2xl font-semibold text-[#34D399] tabular-nums">
                  {summary.bugsResolved}
                </div>
                <div className="mt-1 text-[11px] text-[#718096]">
                  {summary.statusChanges} total transitions
                </div>
              </div>

              <div
                data-testid="analytics-kpi-reopened"
                className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-[#A1AFC4]">
                  <span>Bugs Reopened</span>
                  <RotateCcw className="h-3.5 w-3.5 text-[#FBBF24]" />
                </div>
                <div className="mt-2 text-2xl font-semibold text-[#FBBF24] tabular-nums">
                  {summary.bugsReopened}
                </div>
                <div className="mt-1 text-[11px] text-[#718096]">Returned to active</div>
              </div>

              <div
                data-testid="analytics-kpi-escalations"
                className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-[#A1AFC4]">
                  <span>Severity Escalations</span>
                  <AlertTriangle className="h-3.5 w-3.5 text-[#F87171]" />
                </div>
                <div className="mt-2 text-2xl font-semibold text-[#F87171] tabular-nums">
                  {summary.severityEscalations}
                </div>
                <div className="mt-1 text-[11px] text-[#718096]">
                  {summary.severityChanges} severity / {summary.priorityChanges} priority edits
                </div>
              </div>

              <div
                data-testid="analytics-kpi-collaboration"
                className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-[#A1AFC4]">
                  <span>Collaboration Activity</span>
                  <MessageSquare className="h-3.5 w-3.5 text-[#22D3EE]" />
                </div>
                <div className="mt-2 text-2xl font-semibold text-[#22D3EE] tabular-nums">
                  {summary.collaborationActivity}
                </div>
                <div className="mt-1 text-[11px] text-[#718096]">
                  {summary.commentsAdded} comments · {summary.attachmentsAdded} files
                </div>
              </div>

              <div
                data-testid="analytics-kpi-reproduction"
                className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-[#A1AFC4]">
                  <span>Reproduction Activity</span>
                  <Play className="h-3.5 w-3.5 text-[#3B82F6]" />
                </div>
                <div className="mt-2 text-2xl font-semibold text-[#93C5FD] tabular-nums">
                  {summary.reproductionExecutions}
                </div>
                <div className="mt-1 text-[11px] text-[#718096]">
                  {summary.reproductionPassed} passed · {summary.reproductionFailed} failed
                </div>
              </div>
            </div>

            {!hasAnyWindowActivity ? (
              <div
                data-testid="analytics-empty-state"
                className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-7 text-center"
              >
                <Clock className="mx-auto h-7 w-7 text-[#718096]" />
                <p className="mt-2 text-sm font-medium text-[#F8FAFC]">
                  No stream events recorded in this time window
                </p>
                <p className="mt-1 text-xs text-[#A1AFC4]">
                  Create bugs, change severity/status, post comments, or run automated
                  reproductions. The worker aggregates incoming events into 1-minute tumbling
                  windows continuously.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {/* Chart 1: Bug Lifecycle & Severity Escalations */}
                <div
                  data-testid="analytics-lifecycle-chart"
                  className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-[#F8FAFC]">
                        Bug Lifecycle & Escalations (1m Windows)
                      </h3>
                      <p className="text-[11px] text-[#718096]">
                        Created vs resolved, reopened, and severity escalations
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#A1AFC4]">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#8B5CF6]" /> Created
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#34D399]" /> Resolved
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#F87171]" /> Escalations
                      </span>
                    </div>
                  </div>
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={chartSeries}
                        margin={{ top: 6, right: 12, left: -16, bottom: 0 }}
                      >
                        <defs>
                          <linearGradient id="createdGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#8B5CF6" stopOpacity={0.35} />
                            <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0.0} />
                          </linearGradient>
                          <linearGradient id="resolvedGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#34D399" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="#34D399" stopOpacity={0.0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                        <XAxis
                          dataKey="timeLabel"
                          tick={{ fill: '#718096', fontSize: 10 }}
                          axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                          tickLine={false}
                          minTickGap={24}
                        />
                        <YAxis
                          allowDecimals={false}
                          tick={{ fill: '#718096', fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0B1020',
                            borderColor: 'rgba(255,255,255,0.15)',
                            borderRadius: '0.75rem',
                            fontSize: '12px',
                            color: '#F8FAFC',
                          }}
                          labelFormatter={(_label, payload) =>
                            payload?.[0]?.payload?.windowLabel
                              ? `Window: ${String(payload[0].payload.windowLabel)}`
                              : String(_label)
                          }
                        />
                        <Area
                          type="monotone"
                          dataKey="bugsCreated"
                          name="Bugs Created"
                          stroke="#8B5CF6"
                          strokeWidth={2}
                          fill="url(#createdGrad)"
                        />
                        <Area
                          type="monotone"
                          dataKey="bugsResolved"
                          name="Bugs Resolved"
                          stroke="#34D399"
                          strokeWidth={2}
                          fill="url(#resolvedGrad)"
                        />
                        <Area
                          type="monotone"
                          dataKey="severityEscalations"
                          name="Severity Escalations"
                          stroke="#F87171"
                          strokeWidth={2}
                          fillOpacity={0}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* Chart 2: Collaboration & Automated Reproduction Activity */}
                <div
                  data-testid="analytics-collaboration-chart"
                  className="rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-[#F8FAFC]">
                        Collaboration & Automated Reproduction (1m Windows)
                      </h3>
                      <p className="text-[11px] text-[#718096]">
                        Comments, attachments, checklists & Playwright runs
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#A1AFC4]">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#22D3EE]" /> Collaboration
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#3B82F6]" /> Reproductions
                      </span>
                    </div>
                  </div>
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={chartSeries}
                        margin={{ top: 6, right: 12, left: -16, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                        <XAxis
                          dataKey="timeLabel"
                          tick={{ fill: '#718096', fontSize: 10 }}
                          axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                          tickLine={false}
                          minTickGap={24}
                        />
                        <YAxis
                          allowDecimals={false}
                          tick={{ fill: '#718096', fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0B1020',
                            borderColor: 'rgba(255,255,255,0.15)',
                            borderRadius: '0.75rem',
                            fontSize: '12px',
                            color: '#F8FAFC',
                          }}
                          labelFormatter={(_label, payload) =>
                            payload?.[0]?.payload?.windowLabel
                              ? `Window: ${String(payload[0].payload.windowLabel)}`
                              : String(_label)
                          }
                        />
                        <Bar
                          dataKey="collaborationActivity"
                          name="Collaboration Activity"
                          fill="#22D3EE"
                          radius={[4, 4, 0, 0]}
                        />
                        <Bar
                          dataKey="reproductionExecutions"
                          name="Reproduction Runs"
                          fill="#3B82F6"
                          radius={[4, 4, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-3 text-[11px] text-[#718096]">
              <span>
                Window coverage: {new Date(analytics.scope.from).toLocaleTimeString()} –{' '}
                {new Date(analytics.scope.to).toLocaleTimeString()} (
                {analytics.series.length} × 1m buckets)
              </span>
              <span>Total processed stream events: {freshness?.totalProcessedEvents ?? 0}</span>
            </div>
          </div>
        )}
      </GlassCard>
    </section>
  );
};
