-- DebugBridge Phase 2 Initial PostgreSQL Schema
-- Requires PostgreSQL 15+ (enforced by migration runner preflight check)

-- =========================================================
-- 0. TRIGGER FUNCTIONS
-- =========================================================

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD THEN
    NEW.updated_at = NOW();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION validate_bug_issue_key()
RETURNS TRIGGER AS $$
DECLARE
  v_prefix TEXT;
BEGIN
  SELECT p.issue_prefix
  INTO v_prefix
  FROM projects p
  WHERE p.id = NEW.project_id
    AND p.workspace_id = NEW.workspace_id;

  IF v_prefix IS NULL THEN
    RAISE EXCEPTION 'Project % not found in workspace %', NEW.project_id, NEW.workspace_id;
  END IF;

  IF NEW.issue_key <> (v_prefix || '-' || NEW.issue_number::text) THEN
    RAISE EXCEPTION 'issue_key (%) must equal %-%, got mismatch for project %',
      NEW.issue_key, v_prefix, NEW.issue_number, NEW.project_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_project_prefix_change_with_bugs()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.issue_prefix IS DISTINCT FROM OLD.issue_prefix THEN
    IF EXISTS (
      SELECT 1
      FROM bug_reports br
      WHERE br.project_id = OLD.id
    ) THEN
      RAISE EXCEPTION
        'Cannot change issue_prefix from % to % for project % while bug reports exist; use a transactional prefix migration',
        OLD.issue_prefix, NEW.issue_prefix, OLD.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- =========================================================
-- 1. USERS & AUTHENTICATION
-- =========================================================

CREATE TABLE users (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email             TEXT NOT NULL,
  password_hash     TEXT NOT NULL,
  full_name         TEXT NOT NULL CHECK (CHAR_LENGTH(BTRIM(full_name)) > 0),
  initials          VARCHAR(4) NOT NULL CHECK (CHAR_LENGTH(BTRIM(initials)) BETWEEN 1 AND 4),
  avatar_url        TEXT,
  avatar_color      VARCHAR(32),
  job_title         TEXT,
  availability      TEXT NOT NULL DEFAULT 'online'
                    CHECK (availability IN ('online', 'focused', 'in_review', 'offline')),
  email_verified_at TIMESTAMPTZ,
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at        TIMESTAMPTZ,
  CONSTRAINT users_email_uq UNIQUE (email),
  CONSTRAINT users_email_normalized_chk CHECK (
    email = LOWER(BTRIM(email))
    AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  )
);

CREATE UNIQUE INDEX users_email_lower_uidx ON users (LOWER(email));
CREATE INDEX users_active_idx ON users (is_active) WHERE deleted_at IS NULL;

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_sessions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  user_agent         TEXT,
  ip_address         INET,
  expires_at         TIMESTAMPTZ NOT NULL,
  revoked_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT user_sessions_expiry_chk CHECK (expires_at > created_at)
);

CREATE INDEX user_sessions_user_active_idx
  ON user_sessions (user_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE auth_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  token_type  TEXT NOT NULL CHECK (token_type IN ('email_verification', 'password_reset')),
  expires_at  TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT auth_tokens_expiry_chk CHECK (expires_at > created_at)
);

CREATE INDEX auth_tokens_user_type_idx
  ON auth_tokens (user_id, token_type)
  WHERE consumed_at IS NULL;

-- =========================================================
-- 2. WORKSPACES & MEMBERSHIP
-- =========================================================

CREATE TABLE workspaces (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name              TEXT NOT NULL CHECK (CHAR_LENGTH(BTRIM(name)) > 0),
  slug              TEXT NOT NULL UNIQUE
                    CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  organization_name TEXT,
  region            TEXT NOT NULL DEFAULT 'us-east-1',
  plan_tier         TEXT NOT NULL DEFAULT 'free'
                    CHECK (plan_tier IN ('free', 'pro', 'enterprise')),
  created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at       TIMESTAMPTZ
);

CREATE INDEX workspaces_active_idx
  ON workspaces (created_at DESC)
  WHERE archived_at IS NULL;

CREATE TRIGGER trg_workspaces_updated_at
  BEFORE UPDATE ON workspaces
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE workspace_members (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'member'
               CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  status       TEXT NOT NULL DEFAULT 'active'
               CHECK (status IN ('invited', 'active', 'suspended')),
  invited_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  joined_at    TIMESTAMPTZ DEFAULT NOW(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT workspace_members_ws_user_uq UNIQUE (workspace_id, user_id),
  CONSTRAINT workspace_members_joined_chk CHECK (
    (status = 'active' AND joined_at IS NOT NULL)
    OR (status = 'invited' AND joined_at IS NULL)
    OR (status = 'suspended')
  )
);

CREATE INDEX workspace_members_user_idx ON workspace_members (user_id, status);
CREATE INDEX workspace_members_ws_role_idx
  ON workspace_members (workspace_id, role)
  WHERE status = 'active';

CREATE TRIGGER trg_workspace_members_updated_at
  BEFORE UPDATE ON workspace_members
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =========================================================
-- 3. PROJECTS & PROJECT MEMBERSHIP
-- =========================================================

CREATE TABLE projects (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name              TEXT NOT NULL CHECK (CHAR_LENGTH(BTRIM(name)) > 0),
  slug              TEXT NOT NULL CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  issue_prefix      VARCHAR(10) NOT NULL CHECK (issue_prefix ~ '^[A-Z][A-Z0-9]{1,9}$'),
  next_issue_number INTEGER NOT NULL DEFAULT 1 CHECK (next_issue_number >= 1),
  description       TEXT,
  repository_slug   TEXT,
  environment       TEXT NOT NULL DEFAULT 'production',
  health_status     TEXT NOT NULL DEFAULT 'healthy'
                    CHECK (health_status IN ('healthy', 'attention', 'critical')),
  created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at       TIMESTAMPTZ,
  CONSTRAINT projects_ws_slug_uq UNIQUE (workspace_id, slug),
  CONSTRAINT projects_ws_prefix_uq UNIQUE (workspace_id, issue_prefix),
  CONSTRAINT projects_ws_id_uq UNIQUE (workspace_id, id)
);

CREATE INDEX projects_workspace_active_idx
  ON projects (workspace_id, updated_at DESC)
  WHERE archived_at IS NULL;

CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_projects_immutable_prefix
  BEFORE UPDATE OF issue_prefix ON projects
  FOR EACH ROW EXECUTE FUNCTION prevent_project_prefix_change_with_bugs();

CREATE TABLE project_members (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  project_id   UUID NOT NULL,
  user_id      UUID NOT NULL,
  role         TEXT NOT NULL DEFAULT 'contributor'
               CHECK (role IN ('lead', 'contributor', 'triager', 'viewer')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT project_members_proj_user_uq UNIQUE (project_id, user_id),
  CONSTRAINT project_members_project_fk
    FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT project_members_ws_member_fk
    FOREIGN KEY (workspace_id, user_id)
    REFERENCES workspace_members(workspace_id, user_id) ON DELETE CASCADE
);

CREATE INDEX project_members_user_idx ON project_members (workspace_id, user_id);

CREATE TRIGGER trg_project_members_updated_at
  BEFORE UPDATE ON project_members
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =========================================================
-- 4. BUG REPORTS, REPRO STEPS & CHECKLISTS
-- =========================================================

CREATE TABLE bug_reports (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  project_id   UUID NOT NULL,
  issue_number INTEGER NOT NULL CHECK (issue_number >= 1),
  issue_key    TEXT NOT NULL CHECK (issue_key ~ '^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$'),
  title        TEXT NOT NULL CHECK (CHAR_LENGTH(BTRIM(title)) > 0),
  description  TEXT,
  module_name  TEXT,
  severity     TEXT NOT NULL DEFAULT 'medium'
               CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  status       TEXT NOT NULL DEFAULT 'open'
               CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  environment  TEXT,
  reporter_id  UUID REFERENCES users(id) ON DELETE SET NULL,
  assignee_id  UUID,
  resolved_at  TIMESTAMPTZ,
  closed_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at   TIMESTAMPTZ,
  CONSTRAINT bug_reports_proj_num_uq UNIQUE (project_id, issue_number),
  CONSTRAINT bug_reports_ws_key_uq UNIQUE (workspace_id, issue_key),
  CONSTRAINT bug_reports_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT bug_reports_ws_proj_id_uq UNIQUE (workspace_id, project_id, id),
  CONSTRAINT bug_reports_key_number_chk CHECK (SPLIT_PART(issue_key, '-', 2) = issue_number::text),
  CONSTRAINT bug_reports_closed_ts_chk CHECK (status <> 'closed' OR closed_at IS NOT NULL),
  CONSTRAINT bug_reports_project_fk
    FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT bug_reports_assignee_ws_fk
    FOREIGN KEY (workspace_id, assignee_id)
    REFERENCES workspace_members(workspace_id, user_id) ON DELETE SET NULL (assignee_id)
);

CREATE INDEX bug_reports_ws_status_updated_idx
  ON bug_reports (workspace_id, status, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX bug_reports_proj_status_sev_idx
  ON bug_reports (project_id, status, severity, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX bug_reports_assignee_open_idx
  ON bug_reports (workspace_id, assignee_id, status)
  WHERE deleted_at IS NULL AND assignee_id IS NOT NULL;

CREATE INDEX bug_reports_reporter_idx
  ON bug_reports (workspace_id, reporter_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE TRIGGER trg_bug_reports_updated_at
  BEFORE UPDATE ON bug_reports
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_bug_reports_validate_issue_key
  BEFORE INSERT OR UPDATE OF project_id, issue_number, issue_key ON bug_reports
  FOR EACH ROW EXECUTE FUNCTION validate_bug_issue_key();

CREATE TABLE bug_reproduction_steps (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bug_report_id   UUID NOT NULL REFERENCES bug_reports(id) ON DELETE CASCADE,
  step_order      INTEGER NOT NULL CHECK (step_order >= 1),
  instruction     TEXT NOT NULL CHECK (CHAR_LENGTH(BTRIM(instruction)) > 0),
  expected_result TEXT,
  actual_result   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT bug_repro_steps_order_uq
    UNIQUE (bug_report_id, step_order) DEFERRABLE INITIALLY DEFERRED
);

CREATE TRIGGER trg_bug_reproduction_steps_updated_at
  BEFORE UPDATE ON bug_reproduction_steps
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE bug_checklist_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bug_report_id UUID NOT NULL REFERENCES bug_reports(id) ON DELETE CASCADE,
  title         TEXT NOT NULL CHECK (CHAR_LENGTH(BTRIM(title)) > 0),
  position      INTEGER NOT NULL CHECK (position >= 1),
  is_completed  BOOLEAN NOT NULL DEFAULT FALSE,
  completed_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  completed_at  TIMESTAMPTZ,
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT bug_checklist_pos_uq
    UNIQUE (bug_report_id, position) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT bug_checklist_completion_chk CHECK (
    (is_completed = FALSE AND completed_at IS NULL AND completed_by IS NULL)
    OR (is_completed = TRUE AND completed_at IS NOT NULL)
  )
);

CREATE TRIGGER trg_bug_checklist_items_updated_at
  BEFORE UPDATE ON bug_checklist_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =========================================================
-- 5. COMMENTS, ATTACHMENTS & ACTIVITY EVENTS
-- =========================================================

CREATE TABLE bug_comments (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bug_report_id     UUID NOT NULL REFERENCES bug_reports(id) ON DELETE CASCADE,
  author_id         UUID REFERENCES users(id) ON DELETE SET NULL,
  parent_comment_id UUID,
  body              TEXT NOT NULL CHECK (CHAR_LENGTH(BTRIM(body)) > 0),
  is_internal       BOOLEAN NOT NULL DEFAULT FALSE,
  edited_at         TIMESTAMPTZ,
  deleted_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT bug_comments_bug_id_uq UNIQUE (bug_report_id, id),
  CONSTRAINT bug_comments_parent_fk
    FOREIGN KEY (bug_report_id, parent_comment_id)
    REFERENCES bug_comments(bug_report_id, id) ON DELETE CASCADE
);

CREATE INDEX bug_comments_bug_created_idx
  ON bug_comments (bug_report_id, created_at ASC)
  WHERE deleted_at IS NULL;

CREATE TRIGGER trg_bug_comments_updated_at
  BEFORE UPDATE ON bug_comments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE bug_attachments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     UUID NOT NULL,
  bug_report_id    UUID NOT NULL,
  comment_id       UUID,
  uploaded_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  file_name        TEXT NOT NULL CHECK (CHAR_LENGTH(BTRIM(file_name)) > 0),
  mime_type        TEXT NOT NULL,
  file_size_bytes  BIGINT NOT NULL CHECK (file_size_bytes > 0),
  storage_provider TEXT NOT NULL DEFAULT 's3'
                   CHECK (storage_provider IN ('local', 's3', 'gcs', 'r2')),
  storage_key      TEXT NOT NULL,
  checksum_sha256  CHAR(64) CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[a-f0-9]{64}$'),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT bug_attachments_bug_fk
    FOREIGN KEY (workspace_id, bug_report_id)
    REFERENCES bug_reports(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT bug_attachments_comment_fk
    FOREIGN KEY (bug_report_id, comment_id)
    REFERENCES bug_comments(bug_report_id, id) ON DELETE SET NULL (comment_id)
);

CREATE INDEX bug_attachments_bug_idx ON bug_attachments (bug_report_id, created_at DESC);
CREATE INDEX bug_attachments_comment_idx
  ON bug_attachments (comment_id)
  WHERE comment_id IS NOT NULL;

CREATE TABLE bug_activity_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL,
  project_id    UUID NOT NULL,
  bug_report_id UUID NOT NULL,
  actor_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type    TEXT NOT NULL CHECK (
    event_type IN (
      'bug_created',
      'status_changed',
      'severity_changed',
      'assignee_changed',
      'comment_added',
      'attachment_added',
      'repro_updated',
      'checklist_updated',
      'bug_resolved',
      'bug_reopened'
    )
  ),
  field_name    TEXT,
  old_value     JSONB,
  new_value     JSONB,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT bug_activity_bug_fk
    FOREIGN KEY (workspace_id, project_id, bug_report_id)
    REFERENCES bug_reports(workspace_id, project_id, id) ON DELETE CASCADE
);

CREATE INDEX bug_activity_ws_created_idx
  ON bug_activity_events (workspace_id, created_at DESC);

CREATE INDEX bug_activity_proj_created_idx
  ON bug_activity_events (project_id, created_at DESC);

CREATE INDEX bug_activity_bug_created_idx
  ON bug_activity_events (bug_report_id, created_at DESC);
