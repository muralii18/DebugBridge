import { closeDbPool, getDbPool, isDatabaseConfigured } from '../config/database';
import {
  DEFAULT_ANALYTICS_BATCH_SIZE,
  DEFAULT_ANALYTICS_WORKER_NAME,
  backfillHistoricalAnalytics,
} from '../services/streamAnalyticsWorker.service';

interface SourceRangeRow {
  total_events: string;
  unprocessed_before: string;
  earliest_at: Date | string | null;
  latest_at: Date | string | null;
}

interface ReconciliationRow {
  source_created: string;
  source_critical: string;
  source_high: string;
  source_medium: string;
  source_low: string;
  source_resolved: string;
  source_reopened: string;
  source_comments: string;
  source_attachments: string;
  window_created: string;
  window_critical: string;
  window_high: string;
  window_medium: string;
  window_low: string;
  window_resolved: string;
  window_reopened: string;
  window_comments: string;
  window_attachments: string;
}

const run = async (): Promise<void> => {
  if (!isDatabaseConfigured()) {
    throw new Error('PostgreSQL database is not configured.');
  }

  const pool = getDbPool();
  if (!pool) {
    throw new Error('Database connection pool unavailable.');
  }

  const preRes = await pool.query<SourceRangeRow>(`
    SELECT
      COUNT(bae.id)::text AS total_events,
      COUNT(bae.id) FILTER (WHERE ape.event_id IS NULL)::text AS unprocessed_before,
      MIN(bae.created_at) AS earliest_at,
      MAX(bae.created_at) AS latest_at
    FROM bug_activity_events bae
    LEFT JOIN analytics_processed_events ape
      ON ape.event_id = bae.id
  `);

  const pre = preRes.rows[0];
  console.log('Historical source audit:', {
    workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    totalEventsInSource: Number(pre?.total_events ?? 0),
    unprocessedBefore: Number(pre?.unprocessed_before ?? 0),
    earliestEventAt: pre?.earliest_at ? new Date(pre.earliest_at).toISOString() : null,
    latestEventAt: pre?.latest_at ? new Date(pre.latest_at).toISOString() : null,
  });

  const backfill = await backfillHistoricalAnalytics({
    pool,
    workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    batchSize: DEFAULT_ANALYTICS_BATCH_SIZE,
  });

  const postRes = await pool.query<ReconciliationRow>(`
    WITH src AS (
      SELECT
        COUNT(*) FILTER (WHERE bae.event_type = 'bug_created') AS created_cnt,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'bug_created'
            AND LOWER(TRIM(COALESCE(bae.new_value->>'severity', br.severity, ''))) = 'critical'
        ) AS critical_cnt,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'bug_created'
            AND LOWER(TRIM(COALESCE(bae.new_value->>'severity', br.severity, ''))) = 'high'
        ) AS high_cnt,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'bug_created'
            AND LOWER(TRIM(COALESCE(bae.new_value->>'severity', br.severity, ''))) = 'medium'
        ) AS medium_cnt,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'bug_created'
            AND LOWER(TRIM(COALESCE(bae.new_value->>'severity', br.severity, ''))) = 'low'
        ) AS low_cnt,
        COUNT(*) FILTER (WHERE bae.event_type = 'bug_resolved') AS resolved_cnt,
        COUNT(*) FILTER (WHERE bae.event_type = 'bug_reopened') AS reopened_cnt,
        COUNT(*) FILTER (WHERE bae.event_type = 'comment_added') AS comments_cnt,
        COUNT(*) FILTER (WHERE bae.event_type = 'attachment_added') AS attachments_cnt
      FROM bug_activity_events bae
      JOIN bug_reports br
        ON br.id = bae.bug_report_id
    ),
    win AS (
      SELECT
        COALESCE(SUM(bugs_created), 0) AS created_cnt,
        COALESCE(SUM(bugs_created_critical), 0) AS critical_cnt,
        COALESCE(SUM(bugs_created_high), 0) AS high_cnt,
        COALESCE(SUM(bugs_created_medium), 0) AS medium_cnt,
        COALESCE(SUM(bugs_created_low), 0) AS low_cnt,
        COALESCE(SUM(bugs_resolved), 0) AS resolved_cnt,
        COALESCE(SUM(bugs_reopened), 0) AS reopened_cnt,
        COALESCE(SUM(comments_added), 0) AS comments_cnt,
        COALESCE(SUM(attachments_added), 0) AS attachments_cnt
      FROM analytics_tumbling_windows_1m
    )
    SELECT
      src.created_cnt::text AS source_created,
      src.critical_cnt::text AS source_critical,
      src.high_cnt::text AS source_high,
      src.medium_cnt::text AS source_medium,
      src.low_cnt::text AS source_low,
      src.resolved_cnt::text AS source_resolved,
      src.reopened_cnt::text AS source_reopened,
      src.comments_cnt::text AS source_comments,
      src.attachments_cnt::text AS source_attachments,
      win.created_cnt::text AS window_created,
      win.critical_cnt::text AS window_critical,
      win.high_cnt::text AS window_high,
      win.medium_cnt::text AS window_medium,
      win.low_cnt::text AS window_low,
      win.resolved_cnt::text AS window_resolved,
      win.reopened_cnt::text AS window_reopened,
      win.comments_cnt::text AS window_comments,
      win.attachments_cnt::text AS window_attachments
    FROM src, win
  `);

  const rec = postRes.rows[0];
  console.log('Backfill execution result:', backfill);
  console.log('Source vs Analytics window totals:', rec);
};

run()
  .catch((error) => {
    console.error('[Analytics Backfill Error]', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDbPool();
  });
