import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';
import { AnalyticsRange } from '../validators/analytics.validator';
import { DEFAULT_ANALYTICS_WORKER_NAME } from './streamAnalyticsWorker.service';

export interface AnalyticsWindowPoint {
  windowStart: string;
  windowEnd: string;
  bugsCreated: number;
  bugsCreatedCritical: number;
  bugsCreatedHigh: number;
  bugsCreatedMedium: number;
  bugsCreatedLow: number;
  bugsResolved: number;
  bugsReopened: number;
  statusChanges: number;
  severityChanges: number;
  severityEscalations: number;
  priorityChanges: number;
  assigneeChanges: number;
  commentsAdded: number;
  attachmentsAdded: number;
  reproductionUpdates: number;
  checklistUpdates: number;
  collaborationActivity: number;
  reproductionExecutions: number;
  reproductionPassed: number;
  reproductionFailed: number;
}

export interface AnalyticsSummaryTotals {
  bugsCreated: number;
  bugsCreatedCritical: number;
  bugsCreatedHigh: number;
  bugsCreatedMedium: number;
  bugsCreatedLow: number;
  bugsResolved: number;
  bugsReopened: number;
  statusChanges: number;
  severityChanges: number;
  severityEscalations: number;
  priorityChanges: number;
  assigneeChanges: number;
  commentsAdded: number;
  attachmentsAdded: number;
  reproductionUpdates: number;
  checklistUpdates: number;
  collaborationActivity: number;
  reproductionExecutions: number;
  reproductionPassed: number;
  reproductionFailed: number;
}

export type WorkerFreshnessStatus =
  | 'healthy'
  | 'lagging'
  | 'stale'
  | 'not_started'
  | 'error';

export interface AnalyticsWorkerFreshness {
  workerName: string;
  status: WorkerFreshnessStatus;
  lastProcessedCreatedAt: string | null;
  lastSuccessfulRunAt: string | null;
  totalProcessedEvents: number;
  pendingEvents: number;
  oldestPendingAt: string | null;
  lagSeconds: number | null;
  lastError: string | null;
}

export interface StreamAnalyticsResult {
  scope: {
    workspaceId: string;
    projectId: string | null;
    range: AnalyticsRange;
    from: string;
    to: string;
    windowSizeMinutes: 1;
  };
  summary: AnalyticsSummaryTotals;
  series: AnalyticsWindowPoint[];
  freshness: AnalyticsWorkerFreshness;
}

interface WindowRow {
  window_start: Date | string;
  window_end: Date | string;
  bugs_created: number;
  bugs_created_critical: number;
  bugs_created_high: number;
  bugs_created_medium: number;
  bugs_created_low: number;
  bugs_resolved: number;
  bugs_reopened: number;
  status_changes: number;
  severity_changes: number;
  severity_escalations: number;
  priority_changes: number;
  assignee_changes: number;
  comments_added: number;
  attachments_added: number;
  reproduction_updates: number;
  checklist_updates: number;
  reproduction_executions: number;
  reproduction_passed: number;
  reproduction_failed: number;
}

interface CheckpointMetaRow {
  last_processed_created_at: Date | string | null;
  last_successful_run_at: Date | string | null;
  total_processed_events: string | number;
  last_error: string | null;
}

interface PendingStatsRow {
  pending_events: number;
  oldest_pending_at: Date | string | null;
}

const RANGE_MINUTES: Record<AnalyticsRange, number> = {
  '15m': 15,
  '1h': 60,
  '24h': 1440,
};

const toIso = (val: Date | string): string =>
  val instanceof Date ? val.toISOString() : new Date(val).toISOString();

const toIsoOrNull = (val: Date | string | null): string | null =>
  val === null ? null : toIso(val);

const getReadyPool = () => {
  if (!isDatabaseConfigured()) {
    throw new AppError('Database is not configured.', 500);
  }
  const pool = getDbPool();
  if (!pool) {
    throw new AppError('Database connection pool unavailable.', 500);
  }
  return pool;
};

const emptySummary = (): AnalyticsSummaryTotals => ({
  bugsCreated: 0,
  bugsCreatedCritical: 0,
  bugsCreatedHigh: 0,
  bugsCreatedMedium: 0,
  bugsCreatedLow: 0,
  bugsResolved: 0,
  bugsReopened: 0,
  statusChanges: 0,
  severityChanges: 0,
  severityEscalations: 0,
  priorityChanges: 0,
  assigneeChanges: 0,
  commentsAdded: 0,
  attachmentsAdded: 0,
  reproductionUpdates: 0,
  checklistUpdates: 0,
  collaborationActivity: 0,
  reproductionExecutions: 0,
  reproductionPassed: 0,
  reproductionFailed: 0,
});

export const getWorkspaceOrProjectAnalytics = async (params: {
  workspaceId: string;
  projectId?: string | null;
  range: AnalyticsRange;
}): Promise<StreamAnalyticsResult> => {
  const { workspaceId, projectId = null, range } = params;
  const pool = getReadyPool();

  if (projectId) {
    const projectCheck = await pool.query<{ id: string }>(
      `
      SELECT p.id
      FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      WHERE p.id = $1
        AND p.workspace_id = $2
        AND p.archived_at IS NULL
        AND w.archived_at IS NULL
      LIMIT 1
      `,
      [projectId, workspaceId]
    );
    if (projectCheck.rows.length === 0) {
      throw new AppError('Project not found.', 404);
    }
  }

  const minutes = RANGE_MINUTES[range];
  const nowMs = Date.now();
  const toMs = (Math.floor(nowMs / 60_000) + 1) * 60_000;
  const fromMs = toMs - minutes * 60_000;
  const fromIso = new Date(fromMs).toISOString();
  const toIsoStr = new Date(toMs).toISOString();

  const windowQueryParams: unknown[] = [workspaceId, fromIso, toIsoStr];
  let projectFilterSql = '';
  if (projectId) {
    windowQueryParams.push(projectId);
    projectFilterSql = `AND tw.project_id = $${windowQueryParams.length}`;
  }

  const pendingParams: unknown[] = [workspaceId];
  let pendingProjectFilterSql = '';
  if (projectId) {
    pendingParams.push(projectId);
    pendingProjectFilterSql = `AND bae.project_id = $${pendingParams.length}`;
  }

  const [windowsRes, checkpointRes, pendingRes] = await Promise.all([
    pool.query<WindowRow>(
      `
      SELECT
        tw.window_start,
        tw.window_end,
        SUM(tw.bugs_created)::int AS bugs_created,
        SUM(tw.bugs_created_critical)::int AS bugs_created_critical,
        SUM(tw.bugs_created_high)::int AS bugs_created_high,
        SUM(tw.bugs_created_medium)::int AS bugs_created_medium,
        SUM(tw.bugs_created_low)::int AS bugs_created_low,
        SUM(tw.bugs_resolved)::int AS bugs_resolved,
        SUM(tw.bugs_reopened)::int AS bugs_reopened,
        SUM(tw.status_changes)::int AS status_changes,
        SUM(tw.severity_changes)::int AS severity_changes,
        SUM(tw.severity_escalations)::int AS severity_escalations,
        SUM(tw.priority_changes)::int AS priority_changes,
        SUM(tw.assignee_changes)::int AS assignee_changes,
        SUM(tw.comments_added)::int AS comments_added,
        SUM(tw.attachments_added)::int AS attachments_added,
        SUM(tw.reproduction_updates)::int AS reproduction_updates,
        SUM(tw.checklist_updates)::int AS checklist_updates,
        SUM(tw.reproduction_executions)::int AS reproduction_executions,
        SUM(tw.reproduction_passed)::int AS reproduction_passed,
        SUM(tw.reproduction_failed)::int AS reproduction_failed
      FROM analytics_tumbling_windows_1m tw
      JOIN projects p
        ON p.id = tw.project_id
       AND p.workspace_id = tw.workspace_id
      WHERE tw.workspace_id = $1
        AND p.archived_at IS NULL
        AND tw.window_start >= $2::timestamptz
        AND tw.window_start < $3::timestamptz
        ${projectFilterSql}
      GROUP BY tw.window_start, tw.window_end
      ORDER BY tw.window_start ASC
      `,
      windowQueryParams
    ),
    pool.query<CheckpointMetaRow>(
      `
      SELECT
        last_processed_created_at,
        last_successful_run_at,
        total_processed_events,
        last_error
      FROM analytics_worker_checkpoints
      WHERE worker_name = $1
      LIMIT 1
      `,
      [DEFAULT_ANALYTICS_WORKER_NAME]
    ),
    pool.query<PendingStatsRow>(
      `
      SELECT
        COUNT(*)::int AS pending_events,
        MIN(bae.created_at) AS oldest_pending_at
      FROM bug_activity_events bae
      JOIN projects p
        ON p.id = bae.project_id
       AND p.workspace_id = bae.workspace_id
      LEFT JOIN analytics_processed_events ape
        ON ape.event_id = bae.id
      WHERE bae.workspace_id = $1
        AND p.archived_at IS NULL
        AND ape.event_id IS NULL
        ${pendingProjectFilterSql}
      `,
      pendingParams
    ),
  ]);

  const byStartIso = new Map<string, AnalyticsWindowPoint>();
  const summary = emptySummary();

  for (const row of windowsRes.rows) {
    const startIso = toIso(row.window_start);
    const endIso = toIso(row.window_end);
    const collaborationActivity =
      Number(row.comments_added) +
      Number(row.attachments_added) +
      Number(row.reproduction_updates) +
      Number(row.checklist_updates);

    const point: AnalyticsWindowPoint = {
      windowStart: startIso,
      windowEnd: endIso,
      bugsCreated: Number(row.bugs_created),
      bugsCreatedCritical: Number(row.bugs_created_critical),
      bugsCreatedHigh: Number(row.bugs_created_high),
      bugsCreatedMedium: Number(row.bugs_created_medium),
      bugsCreatedLow: Number(row.bugs_created_low),
      bugsResolved: Number(row.bugs_resolved),
      bugsReopened: Number(row.bugs_reopened),
      statusChanges: Number(row.status_changes),
      severityChanges: Number(row.severity_changes),
      severityEscalations: Number(row.severity_escalations),
      priorityChanges: Number(row.priority_changes),
      assigneeChanges: Number(row.assignee_changes),
      commentsAdded: Number(row.comments_added),
      attachmentsAdded: Number(row.attachments_added),
      reproductionUpdates: Number(row.reproduction_updates),
      checklistUpdates: Number(row.checklist_updates),
      collaborationActivity,
      reproductionExecutions: Number(row.reproduction_executions),
      reproductionPassed: Number(row.reproduction_passed),
      reproductionFailed: Number(row.reproduction_failed),
    };

    byStartIso.set(startIso, point);

    summary.bugsCreated += point.bugsCreated;
    summary.bugsCreatedCritical += point.bugsCreatedCritical;
    summary.bugsCreatedHigh += point.bugsCreatedHigh;
    summary.bugsCreatedMedium += point.bugsCreatedMedium;
    summary.bugsCreatedLow += point.bugsCreatedLow;
    summary.bugsResolved += point.bugsResolved;
    summary.bugsReopened += point.bugsReopened;
    summary.statusChanges += point.statusChanges;
    summary.severityChanges += point.severityChanges;
    summary.severityEscalations += point.severityEscalations;
    summary.priorityChanges += point.priorityChanges;
    summary.assigneeChanges += point.assigneeChanges;
    summary.commentsAdded += point.commentsAdded;
    summary.attachmentsAdded += point.attachmentsAdded;
    summary.reproductionUpdates += point.reproductionUpdates;
    summary.checklistUpdates += point.checklistUpdates;
    summary.collaborationActivity += point.collaborationActivity;
    summary.reproductionExecutions += point.reproductionExecutions;
    summary.reproductionPassed += point.reproductionPassed;
    summary.reproductionFailed += point.reproductionFailed;
  }

  const series: AnalyticsWindowPoint[] = [];
  for (let t = fromMs; t < toMs; t += 60_000) {
    const startIso = new Date(t).toISOString();
    const existing = byStartIso.get(startIso);
    if (existing) {
      series.push(existing);
    } else {
      series.push({
        windowStart: startIso,
        windowEnd: new Date(t + 60_000).toISOString(),
        bugsCreated: 0,
        bugsCreatedCritical: 0,
        bugsCreatedHigh: 0,
        bugsCreatedMedium: 0,
        bugsCreatedLow: 0,
        bugsResolved: 0,
        bugsReopened: 0,
        statusChanges: 0,
        severityChanges: 0,
        severityEscalations: 0,
        priorityChanges: 0,
        assigneeChanges: 0,
        commentsAdded: 0,
        attachmentsAdded: 0,
        reproductionUpdates: 0,
        checklistUpdates: 0,
        collaborationActivity: 0,
        reproductionExecutions: 0,
        reproductionPassed: 0,
        reproductionFailed: 0,
      });
    }
  }

  const checkpoint = checkpointRes.rows[0];
  const pendingEvents = Number(pendingRes.rows[0]?.pending_events ?? 0);
  const oldestPendingAt = toIsoOrNull(pendingRes.rows[0]?.oldest_pending_at ?? null);
  const lastSuccessfulRunAt = toIsoOrNull(checkpoint?.last_successful_run_at ?? null);
  const lastProcessedCreatedAt = toIsoOrNull(checkpoint?.last_processed_created_at ?? null);
  const lastError = checkpoint?.last_error ?? null;

  let lagSeconds: number | null = null;
  if (oldestPendingAt) {
    lagSeconds = Math.max(0, Math.round((nowMs - new Date(oldestPendingAt).getTime()) / 1000));
  } else if (lastSuccessfulRunAt) {
    lagSeconds = Math.max(
      0,
      Math.round((nowMs - new Date(lastSuccessfulRunAt).getTime()) / 1000)
    );
  }

  let freshnessStatus: WorkerFreshnessStatus = 'healthy';
  if (lastError) {
    freshnessStatus = 'error';
  } else if (!checkpoint || !lastSuccessfulRunAt) {
    freshnessStatus = 'not_started';
  } else {
    const idleSec = Math.max(
      0,
      Math.round((nowMs - new Date(lastSuccessfulRunAt).getTime()) / 1000)
    );
    if (pendingEvents > 0 && ((lagSeconds !== null && lagSeconds > 10) || pendingEvents >= 50)) {
      freshnessStatus = 'lagging';
    } else if (idleSec > 120) {
      freshnessStatus = 'stale';
    }
  }

  return {
    scope: {
      workspaceId,
      projectId,
      range,
      from: fromIso,
      to: toIsoStr,
      windowSizeMinutes: 1,
    },
    summary,
    series,
    freshness: {
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
      status: freshnessStatus,
      lastProcessedCreatedAt,
      lastSuccessfulRunAt,
      totalProcessedEvents: Number(checkpoint?.total_processed_events ?? 0),
      pendingEvents,
      oldestPendingAt,
      lagSeconds,
      lastError,
    },
  };
};
