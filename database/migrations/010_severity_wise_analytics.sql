-- DebugBridge Phase 9 Gap Closure: Severity-Wise Bug Creation Analytics
-- Adds immutable creation-time severity counters to analytics_tumbling_windows_1m
-- without modifying existing migrations or losing historical records.

ALTER TABLE analytics_tumbling_windows_1m
  ADD COLUMN IF NOT EXISTS bugs_created_critical INTEGER NOT NULL DEFAULT 0 CHECK (bugs_created_critical >= 0),
  ADD COLUMN IF NOT EXISTS bugs_created_high     INTEGER NOT NULL DEFAULT 0 CHECK (bugs_created_high >= 0),
  ADD COLUMN IF NOT EXISTS bugs_created_medium   INTEGER NOT NULL DEFAULT 0 CHECK (bugs_created_medium >= 0),
  ADD COLUMN IF NOT EXISTS bugs_created_low      INTEGER NOT NULL DEFAULT 0 CHECK (bugs_created_low >= 0);

-- Populate creation-time severity counts for already-processed historical bug_created
-- events using new_value->>'severity' first (preserving original creation severity even
-- when a bug's severity was later escalated or downgraded).
WITH historical_severity_counts AS (
  SELECT
    bae.workspace_id,
    bae.project_id,
    ape.window_start,
    COUNT(*) FILTER (WHERE LOWER(COALESCE(bae.new_value->>'severity', br.severity, '')) = 'critical')::int AS critical_cnt,
    COUNT(*) FILTER (WHERE LOWER(COALESCE(bae.new_value->>'severity', br.severity, '')) = 'high')::int     AS high_cnt,
    COUNT(*) FILTER (WHERE LOWER(COALESCE(bae.new_value->>'severity', br.severity, '')) = 'medium')::int   AS medium_cnt,
    COUNT(*) FILTER (WHERE LOWER(COALESCE(bae.new_value->>'severity', br.severity, '')) = 'low')::int      AS low_cnt
  FROM analytics_processed_events ape
  JOIN bug_activity_events bae
    ON bae.id = ape.event_id
  LEFT JOIN bug_reports br
    ON br.id = bae.bug_report_id
  WHERE bae.event_type = 'bug_created'
  GROUP BY bae.workspace_id, bae.project_id, ape.window_start
)
UPDATE analytics_tumbling_windows_1m tw
SET
  bugs_created_critical = GREATEST(tw.bugs_created_critical, h.critical_cnt),
  bugs_created_high     = GREATEST(tw.bugs_created_high, h.high_cnt),
  bugs_created_medium   = GREATEST(tw.bugs_created_medium, h.medium_cnt),
  bugs_created_low      = GREATEST(tw.bugs_created_low, h.low_cnt)
FROM historical_severity_counts h
WHERE tw.workspace_id = h.workspace_id
  AND tw.project_id   = h.project_id
  AND tw.window_start = h.window_start;
