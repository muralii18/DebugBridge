import { Pool } from 'pg';
import { closeDbPool, getDbPool, isDatabaseConfigured } from '../config/database';

export const DEFAULT_ANALYTICS_WORKER_NAME = 'bug_tumbling_1m_aggregator';
export const DEFAULT_ANALYTICS_POLL_INTERVAL_MS = 2000;
export const DEFAULT_ANALYTICS_BATCH_SIZE = 250;
export const DEFAULT_ANALYTICS_LOOKBACK_SECONDS = 300;
const ANALYTICS_ADVISORY_LOCK_KEY = 92837411;

const SEVERITY_RANK: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

interface ActivityStreamRow {
  id: string;
  workspace_id: string;
  project_id: string;
  bug_report_id: string;
  event_type: string;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  created_at: Date | string;
}

interface CheckpointRow {
  worker_name: string;
  last_processed_created_at: Date | string | null;
  last_processed_event_id: string | null;
  total_processed_events: string | number;
  last_successful_run_at: Date | string | null;
  last_error: string | null;
}

export interface WindowMetricAccumulator {
  workspaceId: string;
  projectId: string;
  windowStartIso: string;
  windowEndIso: string;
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
  reproductionExecutions: number;
  reproductionPassed: number;
  reproductionFailed: number;
}

export interface AnalyticsBatchResult {
  acquiredLock: boolean;
  fetchedCount: number;
  processedCount: number;
  duplicateSkippedCount: number;
  windowsUpdated: number;
  hasMore: boolean;
}

/**
 * Aligns any timestamp strictly to its UTC 1-minute tumbling window [start, start + 1m).
 */
export const alignToOneMinuteWindowUtc = (
  timestamp: Date | string
): { windowStart: Date; windowEnd: Date; windowStartIso: string; windowEndIso: string } => {
  const parsed = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const ms = Number.isNaN(parsed.getTime()) ? Date.now() : parsed.getTime();
  const alignedMs = Math.floor(ms / 60_000) * 60_000;
  const windowStart = new Date(alignedMs);
  const windowEnd = new Date(alignedMs + 60_000);
  return {
    windowStart,
    windowEnd,
    windowStartIso: windowStart.toISOString(),
    windowEndIso: windowEnd.toISOString(),
  };
};

/**
 * Returns true strictly when oldValue.severity and newValue.severity are both recognized
 * severity levels and newValue represents a strict increase in rank.
 */
export const isSeverityEscalation = (
  oldValue: unknown,
  newValue: unknown
): boolean => {
  if (
    !oldValue ||
    typeof oldValue !== 'object' ||
    !newValue ||
    typeof newValue !== 'object'
  ) {
    return false;
  }

  const oldRaw = (oldValue as Record<string, unknown>).severity;
  const newRaw = (newValue as Record<string, unknown>).severity;
  if (typeof oldRaw !== 'string' || typeof newRaw !== 'string') {
    return false;
  }

  const oldRank = SEVERITY_RANK[oldRaw.trim().toLowerCase()];
  const newRank = SEVERITY_RANK[newRaw.trim().toLowerCase()];
  if (oldRank === undefined || newRank === undefined) {
    return false;
  }

  return newRank > oldRank;
};

export type CreationSeverityLevel = 'low' | 'medium' | 'high' | 'critical';

/**
 * Extracts normalized bug creation severity strictly from bug_created.new_value so
 * later severity edits never mutate historical creation severity counters.
 */
export const extractCreationSeverity = (
  newValue: unknown
): CreationSeverityLevel | null => {
  if (!newValue || typeof newValue !== 'object') {
    return null;
  }
  const raw = (newValue as Record<string, unknown>).severity;
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'low' ||
    normalized === 'medium' ||
    normalized === 'high' ||
    normalized === 'critical'
  ) {
    return normalized;
  }
  return null;
};

/**
 * Extracts validated execution outcome classification from reproduction_executed metadata/newValue.
 */
export const classifyReproductionOutcome = (
  newValue: unknown,
  metadata: unknown
): { isPassed: boolean; isFailed: boolean } => {
  const source =
    newValue && typeof newValue === 'object'
      ? (newValue as Record<string, unknown>)
      : metadata && typeof metadata === 'object'
        ? (metadata as Record<string, unknown>)
        : null;

  if (!source) {
    return { isPassed: false, isFailed: false };
  }

  const outcome =
    typeof source.outcome === 'string' ? source.outcome.trim().toLowerCase() : '';
  const status =
    typeof source.status === 'string' ? source.status.trim().toLowerCase() : '';

  if (outcome === 'completed' || status === 'passed') {
    return { isPassed: true, isFailed: false };
  }

  if (
    outcome === 'assertion_failed' ||
    outcome === 'execution_failed' ||
    outcome === 'timed_out' ||
    outcome === 'blocked' ||
    status === 'failed' ||
    status === 'timed_out' ||
    status === 'blocked'
  ) {
    return { isPassed: false, isFailed: true };
  }

  return { isPassed: false, isFailed: false };
};

const getWorkerPool = (overridePool?: Pool): Pool => {
  if (overridePool) return overridePool;
  if (!isDatabaseConfigured()) {
    throw new Error('PostgreSQL database is not configured.');
  }
  const pool = getDbPool();
  if (!pool) {
    throw new Error('PostgreSQL connection pool unavailable.');
  }
  return pool;
};

const sanitizeWorkerErrorMessage = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : 'Analytics batch processing error.';
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[REDACTED_DSN]')
    .replace(/password\s*=\s*[^\s;]+/gi, 'password=[REDACTED]')
    .slice(0, 500);
};

const createEmptyWindowAccumulator = (
  workspaceId: string,
  projectId: string,
  windowStartIso: string,
  windowEndIso: string
): WindowMetricAccumulator => ({
  workspaceId,
  projectId,
  windowStartIso,
  windowEndIso,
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
  reproductionExecutions: 0,
  reproductionPassed: 0,
  reproductionFailed: 0,
});

/**
 * Processes up to `batchSize` unprocessed bug_activity_events inside a single atomic
 * PostgreSQL transaction using advisory + checkpoint locking, lookback gap recovery,
 * ON CONFLICT idempotency ledger inserts, and 1-minute UTC tumbling window upserts.
 */
export const processAnalyticsBatch = async (options?: {
  pool?: Pool;
  workerName?: string;
  batchSize?: number;
  lookbackSeconds?: number;
  fromTimestamp?: Date;
  beforeCommitTestHook?: () => Promise<void> | void;
}): Promise<AnalyticsBatchResult> => {
  const pool = getWorkerPool(options?.pool);
  const workerName = options?.workerName ?? DEFAULT_ANALYTICS_WORKER_NAME;
  const batchSize = Math.max(1, Math.min(options?.batchSize ?? DEFAULT_ANALYTICS_BATCH_SIZE, 1000));
  const lookbackSeconds = Math.max(
    0,
    options?.lookbackSeconds ?? DEFAULT_ANALYTICS_LOOKBACK_SECONDS
  );

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const lockRes = await client.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_xact_lock($1) AS locked`,
      [ANALYTICS_ADVISORY_LOCK_KEY]
    );

    if (!lockRes.rows[0]?.locked) {
      await client.query('ROLLBACK');
      return {
        acquiredLock: false,
        fetchedCount: 0,
        processedCount: 0,
        duplicateSkippedCount: 0,
        windowsUpdated: 0,
        hasMore: false,
      };
    }

    await client.query(
      `
      INSERT INTO analytics_worker_checkpoints (worker_name)
      VALUES ($1)
      ON CONFLICT (worker_name) DO NOTHING
      `,
      [workerName]
    );

    const checkpointRes = await client.query<CheckpointRow>(
      `
      SELECT
        worker_name,
        last_processed_created_at,
        last_processed_event_id,
        total_processed_events,
        last_successful_run_at,
        last_error
      FROM analytics_worker_checkpoints
      WHERE worker_name = $1
      FOR UPDATE
      `,
      [workerName]
    );

    const checkpoint = checkpointRes.rows[0];
    const lastTs = checkpoint?.last_processed_created_at
      ? new Date(checkpoint.last_processed_created_at)
      : null;

    // Explicit fromTimestamp enables historical backfill scans from epoch while
    // normal polling uses checkpoint lookback to catch out-of-order concurrent commits.
    const scanSince = options?.fromTimestamp
      ? options.fromTimestamp
      : lastTs
        ? new Date(Math.max(0, lastTs.getTime() - lookbackSeconds * 1000))
        : new Date(0);

    const eventsRes = await client.query<ActivityStreamRow>(
      `
      SELECT
        bae.id,
        bae.workspace_id,
        bae.project_id,
        bae.bug_report_id,
        bae.event_type,
        bae.old_value,
        bae.new_value,
        bae.metadata,
        bae.created_at
      FROM bug_activity_events bae
      LEFT JOIN analytics_processed_events ape
        ON ape.event_id = bae.id
      WHERE bae.created_at >= $1
        AND ape.event_id IS NULL
      ORDER BY bae.created_at ASC, bae.id ASC
      LIMIT $2
      `,
      [scanSince.toISOString(), batchSize]
    );

    const events = eventsRes.rows;

    if (events.length === 0) {
      await client.query(
        `
        UPDATE analytics_worker_checkpoints
        SET last_successful_run_at = NOW(),
            last_error = NULL
        WHERE worker_name = $1
        `,
        [workerName]
      );
      await client.query('COMMIT');
      return {
        acquiredLock: true,
        fetchedCount: 0,
        processedCount: 0,
        duplicateSkippedCount: 0,
        windowsUpdated: 0,
        hasMore: false,
      };
    }

    const eventIds: string[] = [];
    const eventTypes: string[] = [];
    const eventWindowStarts: string[] = [];
    const windowMapById = new Map<
      string,
      { windowStartIso: string; windowEndIso: string }
    >();

    for (const ev of events) {
      const aligned = alignToOneMinuteWindowUtc(ev.created_at);
      eventIds.push(ev.id);
      eventTypes.push(ev.event_type);
      eventWindowStarts.push(aligned.windowStartIso);
      windowMapById.set(ev.id, {
        windowStartIso: aligned.windowStartIso,
        windowEndIso: aligned.windowEndIso,
      });
    }

    const dedupRes = await client.query<{ event_id: string }>(
      `
      INSERT INTO analytics_processed_events (event_id, event_type, window_start)
      SELECT *
      FROM unnest($1::uuid[], $2::text[], $3::timestamptz[])
      ON CONFLICT (event_id) DO NOTHING
      RETURNING event_id
      `,
      [eventIds, eventTypes, eventWindowStarts]
    );

    const newlyInsertedIds = new Set(dedupRes.rows.map((r) => r.event_id));
    const windowBuckets = new Map<string, WindowMetricAccumulator>();

    let maxCreatedAt: Date | null = lastTs;
    let lastProcessedEventId: string | null = checkpoint?.last_processed_event_id ?? null;

    for (const ev of events) {
      const evCreated =
        ev.created_at instanceof Date ? ev.created_at : new Date(ev.created_at);
      if (!maxCreatedAt || evCreated.getTime() >= maxCreatedAt.getTime()) {
        maxCreatedAt = evCreated;
        lastProcessedEventId = ev.id;
      }

      if (!newlyInsertedIds.has(ev.id)) {
        continue;
      }

      const aligned = windowMapById.get(ev.id)!;
      const key = `${ev.workspace_id}|${ev.project_id}|${aligned.windowStartIso}`;
      let acc = windowBuckets.get(key);
      if (!acc) {
        acc = createEmptyWindowAccumulator(
          ev.workspace_id,
          ev.project_id,
          aligned.windowStartIso,
          aligned.windowEndIso
        );
        windowBuckets.set(key, acc);
      }

      switch (ev.event_type) {
        case 'bug_created': {
          acc.bugsCreated += 1;
          const creationSeverity = extractCreationSeverity(ev.new_value);
          if (creationSeverity === 'critical') acc.bugsCreatedCritical += 1;
          else if (creationSeverity === 'high') acc.bugsCreatedHigh += 1;
          else if (creationSeverity === 'medium') acc.bugsCreatedMedium += 1;
          else if (creationSeverity === 'low') acc.bugsCreatedLow += 1;
          break;
        }
        case 'bug_resolved':
          acc.bugsResolved += 1;
          acc.statusChanges += 1;
          break;
        case 'bug_reopened':
          acc.bugsReopened += 1;
          acc.statusChanges += 1;
          break;
        case 'status_changed':
          acc.statusChanges += 1;
          break;
        case 'severity_changed':
          acc.severityChanges += 1;
          if (isSeverityEscalation(ev.old_value, ev.new_value)) {
            acc.severityEscalations += 1;
          }
          break;
        case 'priority_changed':
          acc.priorityChanges += 1;
          break;
        case 'assignee_changed':
          acc.assigneeChanges += 1;
          break;
        case 'comment_added':
          acc.commentsAdded += 1;
          break;
        case 'attachment_added':
          acc.attachmentsAdded += 1;
          break;
        case 'repro_updated':
          acc.reproductionUpdates += 1;
          break;
        case 'checklist_updated':
          acc.checklistUpdates += 1;
          break;
        case 'reproduction_executed': {
          acc.reproductionExecutions += 1;
          const outcomeCls = classifyReproductionOutcome(ev.new_value, ev.metadata);
          if (outcomeCls.isPassed) acc.reproductionPassed += 1;
          if (outcomeCls.isFailed) acc.reproductionFailed += 1;
          break;
        }
        default:
          break;
      }
    }

    if (windowBuckets.size > 0) {
      const buckets = Array.from(windowBuckets.values());
      await client.query(
        `
        INSERT INTO analytics_tumbling_windows_1m (
          workspace_id,
          project_id,
          window_start,
          window_end,
          bugs_created,
          bugs_created_critical,
          bugs_created_high,
          bugs_created_medium,
          bugs_created_low,
          bugs_resolved,
          bugs_reopened,
          status_changes,
          severity_changes,
          severity_escalations,
          priority_changes,
          assignee_changes,
          comments_added,
          attachments_added,
          reproduction_updates,
          checklist_updates,
          reproduction_executions,
          reproduction_passed,
          reproduction_failed
        )
        SELECT *
        FROM unnest(
          $1::uuid[],
          $2::uuid[],
          $3::timestamptz[],
          $4::timestamptz[],
          $5::int[],
          $6::int[],
          $7::int[],
          $8::int[],
          $9::int[],
          $10::int[],
          $11::int[],
          $12::int[],
          $13::int[],
          $14::int[],
          $15::int[],
          $16::int[],
          $17::int[],
          $18::int[],
          $19::int[],
          $20::int[],
          $21::int[],
          $22::int[],
          $23::int[]
        )
        ON CONFLICT (workspace_id, project_id, window_start)
        DO UPDATE SET
          bugs_created            = analytics_tumbling_windows_1m.bugs_created + EXCLUDED.bugs_created,
          bugs_created_critical   = analytics_tumbling_windows_1m.bugs_created_critical + EXCLUDED.bugs_created_critical,
          bugs_created_high       = analytics_tumbling_windows_1m.bugs_created_high + EXCLUDED.bugs_created_high,
          bugs_created_medium     = analytics_tumbling_windows_1m.bugs_created_medium + EXCLUDED.bugs_created_medium,
          bugs_created_low        = analytics_tumbling_windows_1m.bugs_created_low + EXCLUDED.bugs_created_low,
          bugs_resolved           = analytics_tumbling_windows_1m.bugs_resolved + EXCLUDED.bugs_resolved,
          bugs_reopened           = analytics_tumbling_windows_1m.bugs_reopened + EXCLUDED.bugs_reopened,
          status_changes          = analytics_tumbling_windows_1m.status_changes + EXCLUDED.status_changes,
          severity_changes        = analytics_tumbling_windows_1m.severity_changes + EXCLUDED.severity_changes,
          severity_escalations    = analytics_tumbling_windows_1m.severity_escalations + EXCLUDED.severity_escalations,
          priority_changes        = analytics_tumbling_windows_1m.priority_changes + EXCLUDED.priority_changes,
          assignee_changes        = analytics_tumbling_windows_1m.assignee_changes + EXCLUDED.assignee_changes,
          comments_added          = analytics_tumbling_windows_1m.comments_added + EXCLUDED.comments_added,
          attachments_added       = analytics_tumbling_windows_1m.attachments_added + EXCLUDED.attachments_added,
          reproduction_updates    = analytics_tumbling_windows_1m.reproduction_updates + EXCLUDED.reproduction_updates,
          checklist_updates       = analytics_tumbling_windows_1m.checklist_updates + EXCLUDED.checklist_updates,
          reproduction_executions = analytics_tumbling_windows_1m.reproduction_executions + EXCLUDED.reproduction_executions,
          reproduction_passed     = analytics_tumbling_windows_1m.reproduction_passed + EXCLUDED.reproduction_passed,
          reproduction_failed     = analytics_tumbling_windows_1m.reproduction_failed + EXCLUDED.reproduction_failed
        `,
        [
          buckets.map((b) => b.workspaceId),
          buckets.map((b) => b.projectId),
          buckets.map((b) => b.windowStartIso),
          buckets.map((b) => b.windowEndIso),
          buckets.map((b) => b.bugsCreated),
          buckets.map((b) => b.bugsCreatedCritical),
          buckets.map((b) => b.bugsCreatedHigh),
          buckets.map((b) => b.bugsCreatedMedium),
          buckets.map((b) => b.bugsCreatedLow),
          buckets.map((b) => b.bugsResolved),
          buckets.map((b) => b.bugsReopened),
          buckets.map((b) => b.statusChanges),
          buckets.map((b) => b.severityChanges),
          buckets.map((b) => b.severityEscalations),
          buckets.map((b) => b.priorityChanges),
          buckets.map((b) => b.assigneeChanges),
          buckets.map((b) => b.commentsAdded),
          buckets.map((b) => b.attachmentsAdded),
          buckets.map((b) => b.reproductionUpdates),
          buckets.map((b) => b.checklistUpdates),
          buckets.map((b) => b.reproductionExecutions),
          buckets.map((b) => b.reproductionPassed),
          buckets.map((b) => b.reproductionFailed),
        ]
      );
    }

    if (options?.beforeCommitTestHook) {
      await options.beforeCommitTestHook();
    }

    await client.query(
      `
      UPDATE analytics_worker_checkpoints
      SET
        last_processed_created_at = CASE
          WHEN $2::timestamptz IS NULL THEN last_processed_created_at
          WHEN last_processed_created_at IS NULL THEN $2::timestamptz
          ELSE GREATEST(last_processed_created_at, $2::timestamptz)
        END,
        last_processed_event_id = COALESCE($3::uuid, last_processed_event_id),
        total_processed_events  = total_processed_events + $4::bigint,
        last_successful_run_at  = NOW(),
        last_error              = NULL
      WHERE worker_name = $1
      `,
      [
        workerName,
        maxCreatedAt ? maxCreatedAt.toISOString() : null,
        lastProcessedEventId,
        newlyInsertedIds.size,
      ]
    );

    await client.query('COMMIT');

    return {
      acquiredLock: true,
      fetchedCount: events.length,
      processedCount: newlyInsertedIds.size,
      duplicateSkippedCount: events.length - newlyInsertedIds.size,
      windowsUpdated: windowBuckets.size,
      hasMore: events.length === batchSize,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const safeError = sanitizeWorkerErrorMessage(error);
    await pool
      .query(
        `
        INSERT INTO analytics_worker_checkpoints (worker_name, last_error)
        VALUES ($1, $2)
        ON CONFLICT (worker_name)
        DO UPDATE SET last_error = EXCLUDED.last_error
        `,
        [workerName, safeError]
      )
      .catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Drains consecutive pending batches up to `maxBatchesPerCycle` cleanly.
 */
export const drainAvailableAnalyticsBatches = async (options?: {
  pool?: Pool;
  workerName?: string;
  batchSize?: number;
  lookbackSeconds?: number;
  maxBatchesPerCycle?: number;
}): Promise<{ batches: number; totalProcessed: number }> => {
  const maxBatches = options?.maxBatchesPerCycle ?? 20;
  let batches = 0;
  let totalProcessed = 0;

  while (batches < maxBatches) {
    const result = await processAnalyticsBatch(options);
    batches += 1;
    totalProcessed += result.processedCount;
    if (!result.acquiredLock || !result.hasMore) {
      break;
    }
  }

  return { batches, totalProcessed };
};

export interface HistoricalBackfillResult {
  batches: number;
  totalProcessed: number;
  lockWaitCount: number;
  hitBatchLimit: boolean;
}

/**
 * Safely backfills all unprocessed eligible historical `bug_activity_events` from epoch
 * using the exact same transactional worker logic, advisory lock, and idempotency ledger
 * as live polling so overlapping live worker runs cannot double-count events.
 */
export const backfillHistoricalAnalytics = async (options?: {
  pool?: Pool;
  workerName?: string;
  batchSize?: number;
  maxBatches?: number;
  fromTimestamp?: Date;
  lockRetryMs?: number;
  maxLockRetries?: number;
}): Promise<HistoricalBackfillResult> => {
  const maxBatches = options?.maxBatches ?? 500;
  const fromTimestamp = options?.fromTimestamp ?? new Date(0);
  const lockRetryMs = options?.lockRetryMs ?? 150;
  const maxLockRetries = options?.maxLockRetries ?? 10;

  let batches = 0;
  let totalProcessed = 0;
  let lockWaitCount = 0;
  let consecutiveLockFailures = 0;

  while (batches < maxBatches) {
    const result = await processAnalyticsBatch({
      pool: options?.pool,
      workerName: options?.workerName,
      batchSize: options?.batchSize,
      fromTimestamp,
    });

    if (!result.acquiredLock) {
      lockWaitCount += 1;
      consecutiveLockFailures += 1;
      if (consecutiveLockFailures > maxLockRetries) {
        throw new Error(
          'Unable to acquire analytics advisory lock during historical backfill.'
        );
      }
      await new Promise((resolve) => setTimeout(resolve, lockRetryMs));
      continue;
    }

    consecutiveLockFailures = 0;
    batches += 1;
    totalProcessed += result.processedCount;

    if (!result.hasMore) {
      return {
        batches,
        totalProcessed,
        lockWaitCount,
        hitBatchLimit: false,
      };
    }
  }

  return {
    batches,
    totalProcessed,
    lockWaitCount,
    hitBatchLimit: true,
  };
};

export interface AnalyticsWorkerLoopHandle {
  stop: () => Promise<void>;
}

/**
 * Starts the periodic PostgreSQL stream analytics polling loop cleanly.
 */
export const startAnalyticsWorkerLoop = (options?: {
  pollIntervalMs?: number;
  batchSize?: number;
  lookbackSeconds?: number;
  closePoolOnStop?: boolean;
}): AnalyticsWorkerLoopHandle => {
  const pollIntervalMs = Math.max(
    500,
    options?.pollIntervalMs ?? DEFAULT_ANALYTICS_POLL_INTERVAL_MS
  );
  let stopping = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlightPromise: Promise<void> | null = null;

  const scheduleNext = () => {
    if (stopping) return;
    timer = setTimeout(() => {
      void tick();
    }, pollIntervalMs);
  };

  const tick = async () => {
    if (stopping) return;
    inFlightPromise = (async () => {
      try {
        await drainAvailableAnalyticsBatches({
          batchSize: options?.batchSize,
          lookbackSeconds: options?.lookbackSeconds,
        });
      } catch (error) {
        console.error('[Analytics Worker Error]', sanitizeWorkerErrorMessage(error));
      }
    })();

    await inFlightPromise;
    inFlightPromise = null;
    scheduleNext();
  };

  // Run first tick promptly on startup
  void tick();

  return {
    stop: async () => {
      stopping = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (inFlightPromise) {
        await inFlightPromise;
      }
      if (options?.closePoolOnStop) {
        await closeDbPool();
      }
    },
  };
};
