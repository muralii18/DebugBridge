-- Phase 6.2: Real-Time Debugging Room Chat Messages

CREATE TABLE debugging_room_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES debugging_rooms(id) ON DELETE CASCADE,
  sender_id UUID REFERENCES users(id) ON DELETE SET NULL,
  client_message_id VARCHAR(64),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_debugging_room_messages_content
    CHECK (CHAR_LENGTH(BTRIM(content)) >= 1 AND CHAR_LENGTH(content) <= 2000),
  CONSTRAINT chk_debugging_room_messages_client_id
    CHECK (
      client_message_id IS NULL
      OR (CHAR_LENGTH(BTRIM(client_message_id)) >= 1 AND CHAR_LENGTH(client_message_id) <= 64)
    )
);

CREATE INDEX idx_debugging_room_messages_room_timeline
  ON debugging_room_messages (room_id, created_at ASC, id ASC);

CREATE INDEX idx_debugging_room_messages_sender_id
  ON debugging_room_messages (sender_id)
  WHERE sender_id IS NOT NULL;

CREATE UNIQUE INDEX uq_debugging_room_messages_client_dedup
  ON debugging_room_messages (room_id, sender_id, client_message_id)
  WHERE client_message_id IS NOT NULL AND sender_id IS NOT NULL;

CREATE OR REPLACE FUNCTION validate_debugging_room_message_insert()
RETURNS TRIGGER AS $$
DECLARE
  v_room_status VARCHAR(20);
  v_workspace_id UUID;
  v_bug_deleted_at TIMESTAMPTZ;
  v_project_archived_at TIMESTAMPTZ;
  v_workspace_archived_at TIMESTAMPTZ;
  v_is_active_member BOOLEAN;
BEGIN
  IF NEW.sender_id IS NULL THEN
    RAISE EXCEPTION 'Message sender_id is required when creating a debugging room message.'
      USING ERRCODE = '23514';
  END IF;

  SELECT
    r.status,
    r.workspace_id,
    b.deleted_at,
    p.archived_at,
    w.archived_at
  INTO
    v_room_status,
    v_workspace_id,
    v_bug_deleted_at,
    v_project_archived_at,
    v_workspace_archived_at
  FROM debugging_rooms r
  JOIN bug_reports b ON b.id = r.bug_report_id
  JOIN projects p ON p.id = r.project_id
  JOIN workspaces w ON w.id = r.workspace_id
  WHERE r.id = NEW.room_id
  FOR SHARE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot insert message into nonexistent debugging room.'
      USING ERRCODE = '23503';
  END IF;

  IF v_room_status <> 'active' THEN
    RAISE EXCEPTION 'Cannot insert message into closed debugging room.'
      USING ERRCODE = '23514';
  END IF;

  IF v_bug_deleted_at IS NOT NULL OR v_project_archived_at IS NOT NULL OR v_workspace_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot insert message when bug, project, or workspace is inactive.'
      USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM workspace_members wm
    WHERE wm.workspace_id = v_workspace_id
      AND wm.user_id = NEW.sender_id
      AND wm.status = 'active'
  ) INTO v_is_active_member;

  IF NOT v_is_active_member THEN
    RAISE EXCEPTION 'Message sender must be an active member of the room workspace.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_debugging_room_messages_validate_insert
  BEFORE INSERT ON debugging_room_messages
  FOR EACH ROW
  EXECUTE FUNCTION validate_debugging_room_message_insert();
