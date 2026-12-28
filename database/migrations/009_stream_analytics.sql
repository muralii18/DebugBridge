-- DebugBridge Phase 9: Real-Time Stream Processing Analytics (One-Minute Tumbling Windows)
-- Adds analytics worker checkpoints, idempotent event deduplication ledger,
-- tenant-isolated 1-minute tumbling window aggregations, stream scan index,
-- and extends bug_activity_events.event_type safely for priority & reproduction events.

-- =========================================================
-- 1. EXTEND EXISTING BUG ACTIVITY EVENT TYPES & CURSOR INDEX
-- =========================================================

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  SELECT c.conname
  INTO v_conname
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'bug_activity_events'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%event_type%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format(
      'ALTER TABLE public.bug_activity_events DROP CONSTRAINT %I',
      v_conname
    );
  END IF;
END $$;

ALTER TABLE public.bug_activity_events
  ADD CONSTRAINT bug_activity_events_event_type_chk CHECK (
    event_type IN (
      'bug_created',
      'status_changed',
      'severity_changed',
      'priority_changed',
      'assignee_changed',
      'comment_added',
      'attachment_added',
      'repro_updated',
      'checklist_updated',
      'bug_resolved',
      'bug_reopened',
      'reproduction_executed'
    )
  );

CREATE INDEX IF NOT EXISTS bug_activity_events_stream_cursor_idx
  ON public.bug_activity_events (created_at ASC, id ASC);

-- =========================================================
-- 2. ANALYTICS WORKER CHECKPOINTS
-- =========================================================

CREATE TABLE IF NOT EXISTS analytics_worker_checkpoints (
  worker_name               TEXT PRIMARY KEY
                            CHECK (CHAR_LENGTH(BTRIM(worker_name)) > 0),
  last_processed_created_at TIMESTAMPTZ,
  last_processed_event_id   UUID,
  total_processed_events    BIGINT NOT NULL DEFAULT 0
                            CHECK (total_processed_events >= 0),
  last_successful_run_at    TIMESTAMPTZ,
  last_error                TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_analytics_worker_checkpoints_updated_at
  ON analytics_worker_checkpoints;

CREATE TRIGGER trg_analytics_worker_checkpoints_updated_at
  BEFORE UPDATE ON analytics_worker_checkpoints
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =========================================================
-- 3. IDEMPOTENT PROCESSED EVENTS LEDGER
-- =========================================================

CREATE TABLE IF NOT EXISTS analytics_processed_events (
  event_id     UUID PRIMARY KEY
               REFERENCES bug_activity_events(id) ON DELETE CASCADE,
  event_type   TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS analytics_processed_events_window_idx
  ON analytics_processed_events (window_start DESC);

-- =========================================================
-- 4. ONE-MINUTE TUMBLING WINDOW AGGREGATIONS
-- =========================================================

CREATE TABLE IF NOT EXISTS analytics_tumbling_windows_1m (
  workspace_id            UUID NOT NULL,
  project_id              UUID NOT NULL,
  window_start            TIMESTAMPTZ NOT NULL,
  window_end              TIMESTAMPTZ NOT NULL,
  bugs_created            INTEGER NOT NULL DEFAULT 0 CHECK (bugs_created >= 0),
  bugs_resolved           INTEGER NOT NULL DEFAULT 0 CHECK (bugs_resolved >= 0),
  bugs_reopened           INTEGER NOT NULL DEFAULT 0 CHECK (bugs_reopened >= 0),
  status_changes          INTEGER NOT NULL DEFAULT 0 CHECK (status_changes >= 0),
  severity_changes        INTEGER NOT NULL DEFAULT 0 CHECK (severity_changes >= 0),
  severity_escalations    INTEGER NOT NULL DEFAULT 0 CHECK (severity_escalations >= 0),
  priority_changes        INTEGER NOT NULL DEFAULT 0 CHECK (priority_changes >= 0),
  assignee_changes        INTEGER NOT NULL DEFAULT 0 CHECK (assignee_changes >= 0),
  comments_added          INTEGER NOT NULL DEFAULT 0 CHECK (comments_added >= 0),
  attachments_added       INTEGER NOT NULL DEFAULT 0 CHECK (attachments_added >= 0),
  reproduction_updates    INTEGER NOT NULL DEFAULT 0 CHECK (reproduction_updates >= 0),
  checklist_updates       INTEGER NOT NULL DEFAULT 0 CHECK (checklist_updates >= 0),
  reproduction_executions INTEGER NOT NULL DEFAULT 0 CHECK (reproduction_executions >= 0),
  reproduction_passed     INTEGER NOT NULL DEFAULT 0 CHECK (reproduction_passed >= 0),
  reproduction_failed     INTEGER NOT NULL DEFAULT 0 CHECK (reproduction_failed >= 0),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT analytics_tumbling_1m_pk
    PRIMARY KEY (workspace_id, project_id, window_start),
  CONSTRAINT analytics_tumbling_1m_window_chk
    CHECK (window_end = window_start + INTERVAL '1 minute'),
  CONSTRAINT analytics_tumbling_1m_project_fk
    FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS analytics_tumbling_1m_ws_window_idx
  ON analytics_tumbling_windows_1m (workspace_id, window_start DESC);

CREATE INDEX IF NOT EXISTS analytics_tumbling_1m_proj_window_idx
  ON analytics_tumbling_windows_1m (project_id, window_start DESC);

DROP TRIGGER IF EXISTS trg_analytics_tumbling_windows_1m_updated_at
  ON analytics_tumbling_windows_1m;

CREATE TRIGGER trg_analytics_tumbling_windows_1m_updated_at
  BEFORE UPDATE ON analytics_tumbling_windows_1m
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
