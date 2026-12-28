-- DebugBridge Phase 5, Step 5.1: Add priority, expected_result, and actual_result to bug_reports
ALTER TABLE bug_reports
  ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'medium',
  ADD COLUMN IF NOT EXISTS expected_result TEXT,
  ADD COLUMN IF NOT EXISTS actual_result TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'bug_reports_priority_chk'
  ) THEN
    ALTER TABLE bug_reports
      ADD CONSTRAINT bug_reports_priority_chk
      CHECK (priority IN ('urgent', 'high', 'medium', 'low'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS bug_reports_proj_priority_idx
  ON bug_reports (project_id, priority, updated_at DESC)
  WHERE deleted_at IS NULL;
