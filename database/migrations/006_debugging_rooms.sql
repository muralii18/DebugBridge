-- DebugBridge Phase 6.1: Real-time debugging rooms linked to bug reports
CREATE TABLE debugging_rooms (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL,
  project_id    UUID NOT NULL,
  bug_report_id UUID NOT NULL,
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'closed')),
  closed_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  closed_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT debugging_rooms_bug_fk
    FOREIGN KEY (workspace_id, project_id, bug_report_id)
    REFERENCES bug_reports(workspace_id, project_id, id) ON DELETE CASCADE,
  CONSTRAINT debugging_rooms_closed_ts_chk CHECK (
    (status = 'active' AND closed_at IS NULL)
    OR (status = 'closed' AND closed_at IS NOT NULL)
  )
);

-- Enforce at most one active debugging room per bug report while retaining closed history
CREATE UNIQUE INDEX debugging_rooms_bug_active_uidx
  ON debugging_rooms (bug_report_id)
  WHERE status = 'active';

CREATE INDEX debugging_rooms_ws_proj_status_idx
  ON debugging_rooms (workspace_id, project_id, status, updated_at DESC);

CREATE TRIGGER trg_debugging_rooms_updated_at
  BEFORE UPDATE ON debugging_rooms
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
