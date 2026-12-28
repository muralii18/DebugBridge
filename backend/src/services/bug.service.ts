import { PoolClient } from 'pg';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { ProjectRole } from '../middleware/authorize';
import {
  AttachmentStorageProvider,
  defaultAttachmentStorage,
} from '../storage/attachmentStorage';
import { AppError } from '../utils/AppError';
import {
  BugPriority,
  BugSeverity,
  BugStatus,
  CreateBugInput,
  CreateReproStepInput,
  ListBugsQueryInput,
  ReorderReproStepsInput,
  UpdateBugInput,
  UpdateReproStepInput,
} from '../validators/bug.validator';

export interface BugUserSummary {
  id: string;
  email: string;
  fullName: string;
  initials: string;
  avatarColor: string | null;
}

export interface BugReproStep {
  id: string;
  bugReportId: string;
  stepOrder: number;
  instruction: string;
  expectedResult: string | null;
  actualResult: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BugActivityItem {
  id: string;
  eventType: string;
  fieldName: string | null;
  oldValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  actor: BugUserSummary | null;
  createdAt: string;
}

export interface BugSummary {
  id: string;
  workspaceId: string;
  projectId: string;
  projectName: string;
  projectIssuePrefix: string;
  issueNumber: number;
  issueKey: string;
  title: string;
  description: string | null;
  moduleName: string | null;
  severity: BugSeverity;
  priority: BugPriority;
  status: BugStatus;
  expectedResult: string | null;
  actualResult: string | null;
  environment: string | null;
  reporter: BugUserSummary | null;
  assignee: BugUserSummary | null;
  reproStepCount: number;
  resolvedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BugDetail extends BugSummary {
  reproductionSteps: BugReproStep[];
  activityEvents: BugActivityItem[];
}

export interface PaginatedBugsResult {
  bugs: BugSummary[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

interface BugRow {
  id: string;
  workspace_id: string;
  project_id: string;
  project_name: string;
  project_issue_prefix: string;
  issue_number: number;
  issue_key: string;
  title: string;
  description: string | null;
  module_name: string | null;
  severity: BugSeverity;
  priority: BugPriority;
  status: BugStatus;
  expected_result: string | null;
  actual_result: string | null;
  environment: string | null;
  reporter_id: string | null;
  reporter_email: string | null;
  reporter_full_name: string | null;
  reporter_initials: string | null;
  reporter_avatar_color: string | null;
  assignee_id: string | null;
  assignee_email: string | null;
  assignee_full_name: string | null;
  assignee_initials: string | null;
  assignee_avatar_color: string | null;
  repro_step_count: string;
  resolved_at: Date | string | null;
  closed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ReproStepRow {
  id: string;
  bug_report_id: string;
  step_order: number;
  instruction: string;
  expected_result: string | null;
  actual_result: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ActivityRow {
  id: string;
  event_type: string;
  field_name: string | null;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  actor_id: string | null;
  actor_email: string | null;
  actor_full_name: string | null;
  actor_initials: string | null;
  actor_avatar_color: string | null;
  created_at: Date | string;
}

const ALLOWED_STATUS_TRANSITIONS: Record<BugStatus, readonly BugStatus[]> = {
  open: ['in_progress', 'resolved', 'closed'],
  in_progress: ['open', 'resolved', 'closed'],
  resolved: ['open', 'in_progress', 'closed'],
  closed: ['open', 'in_progress'],
};

const toIso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const toIsoOrNull = (value: Date | string | null): string | null =>
  value === null ? null : toIso(value);

const escapeLikePattern = (raw: string): string =>
  raw.replace(/[\\%_]/g, '\\$&');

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

const mapBugRow = (row: BugRow): BugSummary => ({
  id: row.id,
  workspaceId: row.workspace_id,
  projectId: row.project_id,
  projectName: row.project_name,
  projectIssuePrefix: row.project_issue_prefix,
  issueNumber: Number(row.issue_number),
  issueKey: row.issue_key,
  title: row.title,
  description: row.description,
  moduleName: row.module_name,
  severity: row.severity,
  priority: row.priority,
  status: row.status,
  expectedResult: row.expected_result,
  actualResult: row.actual_result,
  environment: row.environment,
  reporter:
    row.reporter_id && row.reporter_full_name && row.reporter_email && row.reporter_initials
      ? {
          id: row.reporter_id,
          email: row.reporter_email,
          fullName: row.reporter_full_name,
          initials: row.reporter_initials,
          avatarColor: row.reporter_avatar_color,
        }
      : null,
  assignee:
    row.assignee_id && row.assignee_full_name && row.assignee_email && row.assignee_initials
      ? {
          id: row.assignee_id,
          email: row.assignee_email,
          fullName: row.assignee_full_name,
          initials: row.assignee_initials,
          avatarColor: row.assignee_avatar_color,
        }
      : null,
  reproStepCount: Number(row.repro_step_count),
  resolvedAt: toIsoOrNull(row.resolved_at),
  closedAt: toIsoOrNull(row.closed_at),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const mapReproStepRow = (row: ReproStepRow): BugReproStep => ({
  id: row.id,
  bugReportId: row.bug_report_id,
  stepOrder: Number(row.step_order),
  instruction: row.instruction,
  expectedResult: row.expected_result,
  actualResult: row.actual_result,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const mapActivityRow = (row: ActivityRow): BugActivityItem => ({
  id: row.id,
  eventType: row.event_type,
  fieldName: row.field_name,
  oldValue: row.old_value,
  newValue: row.new_value,
  actor:
    row.actor_id && row.actor_full_name && row.actor_email && row.actor_initials
      ? {
          id: row.actor_id,
          email: row.actor_email,
          fullName: row.actor_full_name,
          initials: row.actor_initials,
          avatarColor: row.actor_avatar_color,
        }
      : null,
  createdAt: toIso(row.created_at),
});

const BUG_SELECT_SQL = `
  SELECT
    br.id,
    br.workspace_id,
    br.project_id,
    p.name AS project_name,
    p.issue_prefix AS project_issue_prefix,
    br.issue_number,
    br.issue_key,
    br.title,
    br.description,
    br.module_name,
    br.severity,
    br.priority,
    br.status,
    br.expected_result,
    br.actual_result,
    br.environment,
    br.reporter_id,
    rep.email AS reporter_email,
    rep.full_name AS reporter_full_name,
    rep.initials AS reporter_initials,
    rep.avatar_color AS reporter_avatar_color,
    br.assignee_id,
    asg.email AS assignee_email,
    asg.full_name AS assignee_full_name,
    asg.initials AS assignee_initials,
    asg.avatar_color AS assignee_avatar_color,
    (
      SELECT COUNT(*)::text
      FROM bug_reproduction_steps brs
      WHERE brs.bug_report_id = br.id
    ) AS repro_step_count,
    br.resolved_at,
    br.closed_at,
    br.created_at,
    br.updated_at
  FROM bug_reports br
  JOIN projects p
    ON p.id = br.project_id
   AND p.workspace_id = br.workspace_id
  LEFT JOIN users rep
    ON rep.id = br.reporter_id
  LEFT JOIN users asg
    ON asg.id = br.assignee_id
`;

export const recordBugActivity = async (
  client: Pick<PoolClient, 'query'>,
  params: {
    workspaceId: string;
    projectId: string;
    bugReportId: string;
    actorId: string;
    eventType:
      | 'bug_created'
      | 'status_changed'
      | 'severity_changed'
      | 'priority_changed'
      | 'assignee_changed'
      | 'comment_added'
      | 'attachment_added'
      | 'repro_updated'
      | 'checklist_updated'
      | 'bug_resolved'
      | 'bug_reopened'
      | 'reproduction_executed';
    fieldName?: string | null;
    oldValue?: Record<string, unknown> | null;
    newValue?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> => {
  await client.query(
    `
    INSERT INTO bug_activity_events (
      workspace_id,
      project_id,
      bug_report_id,
      actor_id,
      event_type,
      field_name,
      old_value,
      new_value,
      metadata
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb)
    `,
    [
      params.workspaceId,
      params.projectId,
      params.bugReportId,
      params.actorId,
      params.eventType,
      params.fieldName ?? null,
      params.oldValue ? JSON.stringify(params.oldValue) : null,
      params.newValue ? JSON.stringify(params.newValue) : null,
      JSON.stringify(params.metadata ?? {}),
    ]
  );
};

const fetchReproStepsWithRunner = async (
  runner: Pick<PoolClient, 'query'>,
  bugId: string
): Promise<BugReproStep[]> => {
  const result = await runner.query<ReproStepRow>(
    `
    SELECT
      id,
      bug_report_id,
      step_order,
      instruction,
      expected_result,
      actual_result,
      created_at,
      updated_at
    FROM bug_reproduction_steps
    WHERE bug_report_id = $1
    ORDER BY step_order ASC, created_at ASC
    `,
    [bugId]
  );

  return result.rows.map(mapReproStepRow);
};

const fetchBugDetailWithRunner = async (
  runner: Pick<PoolClient, 'query'>,
  bugId: string,
  workspaceId: string,
  projectId: string
): Promise<BugDetail> => {
  const bugRes = await runner.query<BugRow>(
    `
    ${BUG_SELECT_SQL}
    WHERE br.id = $1
      AND br.workspace_id = $2
      AND br.project_id = $3
      AND br.deleted_at IS NULL
      AND p.archived_at IS NULL
    LIMIT 1
    `,
    [bugId, workspaceId, projectId]
  );

  if (bugRes.rows.length === 0) {
    throw new AppError('Bug report not found.', 404);
  }

  const [steps, activityRes] = await Promise.all([
    fetchReproStepsWithRunner(runner, bugId),
    runner.query<ActivityRow>(
      `
      SELECT
        bae.id,
        bae.event_type,
        bae.field_name,
        bae.old_value,
        bae.new_value,
        bae.actor_id,
        u.email AS actor_email,
        u.full_name AS actor_full_name,
        u.initials AS actor_initials,
        u.avatar_color AS actor_avatar_color,
        bae.created_at
      FROM bug_activity_events bae
      LEFT JOIN users u
        ON u.id = bae.actor_id
      WHERE bae.bug_report_id = $1
        AND bae.workspace_id = $2
        AND bae.project_id = $3
      ORDER BY bae.created_at ASC
      LIMIT 200
      `,
      [bugId, workspaceId, projectId]
    ),
  ]);

  return {
    ...mapBugRow(bugRes.rows[0]),
    reproductionSteps: steps,
    activityEvents: activityRes.rows.map(mapActivityRow),
  };
};

/**
 * Atomically allocates the next project issue number, inserts a bug report
 * with optional initial reproduction steps, and logs a bug_created event.
 */
export const createBugReport = async (
  projectId: string,
  workspaceId: string,
  reporterUserId: string,
  input: CreateBugInput
): Promise<BugDetail> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const projectRes = await client.query<{
      id: string;
      issue_prefix: string;
      next_issue_number: number;
    }>(
      `
      SELECT p.id, p.issue_prefix, p.next_issue_number
      FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      WHERE p.id = $1
        AND p.workspace_id = $2
        AND p.archived_at IS NULL
        AND w.archived_at IS NULL
      FOR UPDATE OF p
      `,
      [projectId, workspaceId]
    );

    if (projectRes.rows.length === 0) {
      throw new AppError('Project not found or archived.', 404);
    }

    const project = projectRes.rows[0];
    const issueNumber = Number(project.next_issue_number);
    const issueKey = `${project.issue_prefix}-${issueNumber}`;

    await client.query(
      `
      UPDATE projects
      SET next_issue_number = next_issue_number + 1
      WHERE id = $1 AND workspace_id = $2
      `,
      [projectId, workspaceId]
    );

    const insertRes = await client.query<{ id: string }>(
      `
      INSERT INTO bug_reports (
        workspace_id,
        project_id,
        issue_number,
        issue_key,
        title,
        description,
        module_name,
        severity,
        priority,
        status,
        expected_result,
        actual_result,
        environment,
        reporter_id
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'open', $10, $11, $12, $13)
      RETURNING id
      `,
      [
        workspaceId,
        projectId,
        issueNumber,
        issueKey,
        input.title,
        input.description ?? null,
        input.moduleName ?? null,
        input.severity,
        input.priority,
        input.expectedResult ?? null,
        input.actualResult ?? null,
        input.environment ?? null,
        reporterUserId,
      ]
    );

    const bugId = insertRes.rows[0].id;

    for (let i = 0; i < input.reproductionSteps.length; i += 1) {
      const step = input.reproductionSteps[i];
      await client.query(
        `
        INSERT INTO bug_reproduction_steps (
          bug_report_id,
          step_order,
          instruction,
          expected_result,
          actual_result
        )
        VALUES ($1, $2, $3, $4, $5)
        `,
        [
          bugId,
          i + 1,
          step.instruction,
          step.expectedResult ?? null,
          step.actualResult ?? null,
        ]
      );
    }

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: reporterUserId,
      eventType: 'bug_created',
      newValue: {
        issueKey,
        title: input.title,
        severity: input.severity,
        priority: input.priority,
        status: 'open',
      },
    });

    const detail = await fetchBugDetailWithRunner(client, bugId, workspaceId, projectId);
    await client.query('COMMIT');
    return detail;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Lists non-deleted bugs for a single project with filtering, search, and pagination.
 */
export const listProjectBugs = async (
  projectId: string,
  workspaceId: string,
  query: ListBugsQueryInput
): Promise<PaginatedBugsResult> => {
  const pool = getReadyPool();

  const conditions: string[] = [
    'br.project_id = $1',
    'br.workspace_id = $2',
    'br.deleted_at IS NULL',
    'p.archived_at IS NULL',
  ];
  const values: unknown[] = [projectId, workspaceId];

  if (query.status) {
    values.push(query.status);
    conditions.push(`br.status = $${values.length}`);
  }
  if (query.severity) {
    values.push(query.severity);
    conditions.push(`br.severity = $${values.length}`);
  }
  if (query.priority) {
    values.push(query.priority);
    conditions.push(`br.priority = $${values.length}`);
  }
  if (query.assigneeId) {
    if (query.assigneeId === 'unassigned') {
      conditions.push('br.assignee_id IS NULL');
    } else {
      values.push(query.assigneeId);
      conditions.push(`br.assignee_id = $${values.length}`);
    }
  }
  if (query.search) {
    values.push(`%${escapeLikePattern(query.search)}%`);
    const searchParam = `$${values.length}`;
    conditions.push(
      `(br.issue_key ILIKE ${searchParam} ESCAPE '\\' OR br.title ILIKE ${searchParam} ESCAPE '\\')`
    );
  }

  const whereClause = conditions.join(' AND ');

  const countRes = await pool.query<{ total: string }>(
    `
    SELECT COUNT(*)::text AS total
    FROM bug_reports br
    JOIN projects p
      ON p.id = br.project_id
     AND p.workspace_id = br.workspace_id
    WHERE ${whereClause}
    `,
    values
  );

  const total = Number(countRes.rows[0]?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  const offset = (query.page - 1) * query.limit;

  const listValues = [...values, query.limit, offset];
  const limitParam = `$${listValues.length - 1}`;
  const offsetParam = `$${listValues.length}`;

  const listRes = await pool.query<BugRow>(
    `
    ${BUG_SELECT_SQL}
    WHERE ${whereClause}
    ORDER BY br.updated_at DESC, br.issue_number DESC
    LIMIT ${limitParam}
    OFFSET ${offsetParam}
    `,
    listValues
  );

  return {
    bugs: listRes.rows.map(mapBugRow),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
    },
  };
};

/**
 * Returns full bug details including ordered reproduction steps and recent activity.
 */
export const getBugById = async (
  bugId: string,
  workspaceId: string,
  projectId: string
): Promise<BugDetail> => {
  const pool = getReadyPool();
  return fetchBugDetailWithRunner(pool, bugId, workspaceId, projectId);
};

/**
 * Updates editable bug fields without allowing mutation of protected identity fields.
 */
export const updateBugReport = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  input: UpdateBugInput
): Promise<BugDetail> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const currentRes = await client.query<{
      id: string;
      severity: BugSeverity;
      priority: BugPriority;
    }>(
      `
      SELECT id, severity, priority
      FROM bug_reports
      WHERE id = $1
        AND workspace_id = $2
        AND project_id = $3
        AND deleted_at IS NULL
      FOR UPDATE
      `,
      [bugId, workspaceId, projectId]
    );

    if (currentRes.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const oldSeverity = currentRes.rows[0].severity;
    const oldPriority = currentRes.rows[0].priority;

    const fields: string[] = [];
    const values: unknown[] = [];

    const addField = (col: string, val: unknown) => {
      values.push(val);
      fields.push(`${col} = $${values.length}`);
    };

    if (input.title !== undefined) addField('title', input.title);
    if (input.description !== undefined) addField('description', input.description);
    if (input.severity !== undefined) addField('severity', input.severity);
    if (input.priority !== undefined) addField('priority', input.priority);
    if (input.expectedResult !== undefined) addField('expected_result', input.expectedResult);
    if (input.actualResult !== undefined) addField('actual_result', input.actualResult);
    if (input.environment !== undefined) addField('environment', input.environment);
    if (input.moduleName !== undefined) addField('module_name', input.moduleName);

    values.push(bugId, workspaceId, projectId);
    const idParam = `$${values.length - 2}`;
    const wsParam = `$${values.length - 1}`;
    const projParam = `$${values.length}`;

    await client.query(
      `
      UPDATE bug_reports
      SET ${fields.join(', ')}
      WHERE id = ${idParam}
        AND workspace_id = ${wsParam}
        AND project_id = ${projParam}
        AND deleted_at IS NULL
      `,
      values
    );

    if (input.severity !== undefined && input.severity !== oldSeverity) {
      await recordBugActivity(client, {
        workspaceId,
        projectId,
        bugReportId: bugId,
        actorId: actorUserId,
        eventType: 'severity_changed',
        fieldName: 'severity',
        oldValue: { severity: oldSeverity },
        newValue: { severity: input.severity },
      });
    }

    if (input.priority !== undefined && input.priority !== oldPriority) {
      await recordBugActivity(client, {
        workspaceId,
        projectId,
        bugReportId: bugId,
        actorId: actorUserId,
        eventType: 'priority_changed',
        fieldName: 'priority',
        oldValue: { priority: oldPriority },
        newValue: { priority: input.priority },
      });
    }

    const detail = await fetchBugDetailWithRunner(client, bugId, workspaceId, projectId);
    await client.query('COMMIT');
    return detail;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Assigns or unassigns a bug to an eligible active project/workspace member.
 */
export const assignBugReport = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  assigneeId: string | null
): Promise<BugDetail> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const bugRes = await client.query<{ id: string; assignee_id: string | null }>(
      `
      SELECT id, assignee_id
      FROM bug_reports
      WHERE id = $1
        AND workspace_id = $2
        AND project_id = $3
        AND deleted_at IS NULL
      FOR UPDATE
      `,
      [bugId, workspaceId, projectId]
    );

    if (bugRes.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    if (assigneeId !== null) {
      const eligibleRes = await client.query<{
        ws_role: string;
        project_member_id: string | null;
      }>(
        `
        SELECT
          wm.role AS ws_role,
          pm.id AS project_member_id
        FROM workspace_members wm
        JOIN users u
          ON u.id = wm.user_id
        LEFT JOIN project_members pm
          ON pm.workspace_id = wm.workspace_id
         AND pm.project_id = $3
         AND pm.user_id = wm.user_id
        WHERE wm.workspace_id = $1
          AND wm.user_id = $2
          AND wm.status = 'active'
          AND u.is_active = TRUE
          AND u.deleted_at IS NULL
        LIMIT 1
        `,
        [workspaceId, assigneeId, projectId]
      );

      if (eligibleRes.rows.length === 0) {
        throw new AppError(
          'Target assignee must be an active member of this workspace.',
          400
        );
      }

      const candidate = eligibleRes.rows[0];
      const hasProjectAccess =
        candidate.project_member_id !== null ||
        candidate.ws_role === 'owner' ||
        candidate.ws_role === 'admin';

      if (!hasProjectAccess) {
        throw new AppError(
          'Target assignee must be an active member of this project or a workspace admin.',
          400
        );
      }
    }

    const oldAssigneeId = bugRes.rows[0].assignee_id;

    if (oldAssigneeId !== assigneeId) {
      await client.query(
        `
        UPDATE bug_reports
        SET assignee_id = $1
        WHERE id = $2 AND workspace_id = $3 AND project_id = $4
        `,
        [assigneeId, bugId, workspaceId, projectId]
      );

      await recordBugActivity(client, {
        workspaceId,
        projectId,
        bugReportId: bugId,
        actorId: actorUserId,
        eventType: 'assignee_changed',
        fieldName: 'assignee_id',
        oldValue: { assigneeId: oldAssigneeId },
        newValue: { assigneeId },
      });
    }

    const detail = await fetchBugDetailWithRunner(client, bugId, workspaceId, projectId);
    await client.query('COMMIT');
    return detail;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Transitions bug status cleanly while preserving resolved_at and closed_at invariants.
 */
export const updateBugStatus = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  nextStatus: BugStatus
): Promise<BugDetail> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const currentRes = await client.query<{
      id: string;
      status: BugStatus;
      resolved_at: Date | string | null;
    }>(
      `
      SELECT id, status, resolved_at
      FROM bug_reports
      WHERE id = $1
        AND workspace_id = $2
        AND project_id = $3
        AND deleted_at IS NULL
      FOR UPDATE
      `,
      [bugId, workspaceId, projectId]
    );

    if (currentRes.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const currentStatus = currentRes.rows[0].status;
    if (currentStatus === nextStatus) {
      throw new AppError(`Bug report is already in "${nextStatus}" status.`, 400);
    }

    if (!ALLOWED_STATUS_TRANSITIONS[currentStatus].includes(nextStatus)) {
      throw new AppError(
        `Invalid status transition from "${currentStatus}" to "${nextStatus}".`,
        400
      );
    }

    if (nextStatus === 'resolved') {
      await client.query(
        `
        UPDATE bug_reports
        SET status = 'resolved',
            resolved_at = NOW(),
            closed_at = NULL
        WHERE id = $1 AND workspace_id = $2 AND project_id = $3
        `,
        [bugId, workspaceId, projectId]
      );
    } else if (nextStatus === 'closed') {
      await client.query(
        `
        UPDATE bug_reports
        SET status = 'closed',
            resolved_at = COALESCE(resolved_at, NOW()),
            closed_at = NOW()
        WHERE id = $1 AND workspace_id = $2 AND project_id = $3
        `,
        [bugId, workspaceId, projectId]
      );
    } else {
      await client.query(
        `
        UPDATE bug_reports
        SET status = $1,
            resolved_at = NULL,
            closed_at = NULL
        WHERE id = $2 AND workspace_id = $3 AND project_id = $4
        `,
        [nextStatus, bugId, workspaceId, projectId]
      );
    }

    const eventType =
      nextStatus === 'resolved'
        ? 'bug_resolved'
        : currentStatus === 'resolved' || currentStatus === 'closed'
          ? 'bug_reopened'
          : 'status_changed';

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: actorUserId,
      eventType,
      fieldName: 'status',
      oldValue: { status: currentStatus },
      newValue: { status: nextStatus },
    });

    const detail = await fetchBugDetailWithRunner(client, bugId, workspaceId, projectId);
    await client.query('COMMIT');
    return detail;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Lists ordered reproduction steps for an active bug report.
 */
export const listReproSteps = async (
  bugId: string,
  workspaceId: string,
  projectId: string
): Promise<BugReproStep[]> => {
  const pool = getReadyPool();
  const bugCheck = await pool.query<{ id: string }>(
    `
    SELECT id FROM bug_reports
    WHERE id = $1 AND workspace_id = $2 AND project_id = $3 AND deleted_at IS NULL
    LIMIT 1
    `,
    [bugId, workspaceId, projectId]
  );
  if (bugCheck.rows.length === 0) {
    throw new AppError('Bug report not found.', 404);
  }

  return fetchReproStepsWithRunner(pool, bugId);
};

const resequenceReproSteps = async (
  client: PoolClient,
  orderedStepIds: string[],
  bugId: string
): Promise<void> => {
  for (let idx = 0; idx < orderedStepIds.length; idx += 1) {
    await client.query(
      `
      UPDATE bug_reproduction_steps
      SET step_order = $1
      WHERE id = $2 AND bug_report_id = $3
      `,
      [idx + 1, orderedStepIds[idx], bugId]
    );
  }
};

/**
 * Adds a reproduction step at the requested position (or appends at the end).
 */
export const addReproStep = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  input: CreateReproStepInput
): Promise<BugReproStep[]> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const bugCheck = await client.query<{ id: string }>(
      `
      SELECT id FROM bug_reports
      WHERE id = $1 AND workspace_id = $2 AND project_id = $3 AND deleted_at IS NULL
      FOR UPDATE
      `,
      [bugId, workspaceId, projectId]
    );
    if (bugCheck.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const existingRes = await client.query<{ id: string }>(
      `
      SELECT id
      FROM bug_reproduction_steps
      WHERE bug_report_id = $1
      ORDER BY step_order ASC, created_at ASC
      FOR UPDATE
      `,
      [bugId]
    );

    const existingIds = existingRes.rows.map((r) => r.id);
    const insertIndex =
      input.stepOrder !== undefined
        ? Math.min(Math.max(0, input.stepOrder - 1), existingIds.length)
        : existingIds.length;

    const tempOrder = existingIds.length + 1;
    const insertedRes = await client.query<{ id: string }>(
      `
      INSERT INTO bug_reproduction_steps (
        bug_report_id,
        step_order,
        instruction,
        expected_result,
        actual_result
      )
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id
      `,
      [
        bugId,
        tempOrder,
        input.instruction,
        input.expectedResult ?? null,
        input.actualResult ?? null,
      ]
    );

    const newId = insertedRes.rows[0].id;
    if (insertIndex < existingIds.length) {
      const finalOrderIds = [...existingIds];
      finalOrderIds.splice(insertIndex, 0, newId);
      await resequenceReproSteps(client, finalOrderIds, bugId);
    }

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: actorUserId,
      eventType: 'repro_updated',
      newValue: { action: 'added', instruction: input.instruction },
    });

    const steps = await fetchReproStepsWithRunner(client, bugId);
    await client.query('COMMIT');
    return steps;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Edits an existing reproduction step and optionally repositions its order.
 */
export const updateReproStep = async (
  bugId: string,
  stepId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  input: UpdateReproStepInput
): Promise<BugReproStep[]> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const bugCheck = await client.query<{ id: string }>(
      `
      SELECT id FROM bug_reports
      WHERE id = $1 AND workspace_id = $2 AND project_id = $3 AND deleted_at IS NULL
      FOR UPDATE
      `,
      [bugId, workspaceId, projectId]
    );
    if (bugCheck.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const existingRes = await client.query<{ id: string }>(
      `
      SELECT id
      FROM bug_reproduction_steps
      WHERE bug_report_id = $1
      ORDER BY step_order ASC, created_at ASC
      FOR UPDATE
      `,
      [bugId]
    );

    const existingIds = existingRes.rows.map((r) => r.id);
    const currentIndex = existingIds.indexOf(stepId);
    if (currentIndex === -1) {
      throw new AppError('Reproduction step not found.', 404);
    }

    const fields: string[] = [];
    const values: unknown[] = [];

    if (input.instruction !== undefined) {
      values.push(input.instruction);
      fields.push(`instruction = $${values.length}`);
    }
    if (input.expectedResult !== undefined) {
      values.push(input.expectedResult);
      fields.push(`expected_result = $${values.length}`);
    }
    if (input.actualResult !== undefined) {
      values.push(input.actualResult);
      fields.push(`actual_result = $${values.length}`);
    }

    if (fields.length > 0) {
      values.push(stepId, bugId);
      await client.query(
        `
        UPDATE bug_reproduction_steps
        SET ${fields.join(', ')}
        WHERE id = $${values.length - 1} AND bug_report_id = $${values.length}
        `,
        values
      );
    }

    if (input.stepOrder !== undefined) {
      const targetIndex = Math.min(Math.max(0, input.stepOrder - 1), existingIds.length - 1);
      if (targetIndex !== currentIndex) {
        const reordered = [...existingIds];
        reordered.splice(currentIndex, 1);
        reordered.splice(targetIndex, 0, stepId);
        await resequenceReproSteps(client, reordered, bugId);
      }
    }

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: actorUserId,
      eventType: 'repro_updated',
      newValue: { action: 'updated', stepId },
    });

    const steps = await fetchReproStepsWithRunner(client, bugId);
    await client.query('COMMIT');
    return steps;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Reorders all reproduction steps of a bug report in a single transaction
 * utilizing the DEFERRABLE INITIALLY DEFERRED unique constraint on step_order.
 */
export const reorderReproSteps = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  input: ReorderReproStepsInput
): Promise<BugReproStep[]> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const bugCheck = await client.query<{ id: string }>(
      `
      SELECT id FROM bug_reports
      WHERE id = $1 AND workspace_id = $2 AND project_id = $3 AND deleted_at IS NULL
      FOR UPDATE
      `,
      [bugId, workspaceId, projectId]
    );
    if (bugCheck.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const existingRes = await client.query<{ id: string }>(
      `
      SELECT id
      FROM bug_reproduction_steps
      WHERE bug_report_id = $1
      ORDER BY step_order ASC
      FOR UPDATE
      `,
      [bugId]
    );

    const existingIds = existingRes.rows.map((r) => r.id);
    const uniqueInputIds = Array.from(new Set(input.stepIds));

    if (
      uniqueInputIds.length !== input.stepIds.length ||
      uniqueInputIds.length !== existingIds.length ||
      !existingIds.every((id) => uniqueInputIds.includes(id))
    ) {
      throw new AppError(
        'stepIds must contain every reproduction step ID for this bug exactly once.',
        400
      );
    }

    await resequenceReproSteps(client, input.stepIds, bugId);

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: actorUserId,
      eventType: 'repro_updated',
      newValue: { action: 'reordered', count: input.stepIds.length },
    });

    const steps = await fetchReproStepsWithRunner(client, bugId);
    await client.query('COMMIT');
    return steps;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Deletes a reproduction step and compacts remaining step_order numbers cleanly.
 */
export const deleteReproStep = async (
  bugId: string,
  stepId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string
): Promise<BugReproStep[]> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const bugCheck = await client.query<{ id: string }>(
      `
      SELECT id FROM bug_reports
      WHERE id = $1 AND workspace_id = $2 AND project_id = $3 AND deleted_at IS NULL
      FOR UPDATE
      `,
      [bugId, workspaceId, projectId]
    );
    if (bugCheck.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const existingRes = await client.query<{ id: string }>(
      `
      SELECT id
      FROM bug_reproduction_steps
      WHERE bug_report_id = $1
      ORDER BY step_order ASC, created_at ASC
      FOR UPDATE
      `,
      [bugId]
    );

    const remainingIds = existingRes.rows
      .map((r) => r.id)
      .filter((id) => id !== stepId);

    if (remainingIds.length === existingRes.rows.length) {
      throw new AppError('Reproduction step not found.', 404);
    }

    await client.query(
      `
      DELETE FROM bug_reproduction_steps
      WHERE id = $1 AND bug_report_id = $2
      `,
      [stepId, bugId]
    );

    await resequenceReproSteps(client, remainingIds, bugId);

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: actorUserId,
      eventType: 'repro_updated',
      newValue: { action: 'deleted', stepId },
    });

    const steps = await fetchReproStepsWithRunner(client, bugId);
    await client.query('COMMIT');
    return steps;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Soft-deletes a bug report while preserving historical database records and
 * safely removing associated evidence attachment blobs from storage.
 */
export const softDeleteBugReport = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  effectiveRole: ProjectRole,
  storageProvider: AttachmentStorageProvider = defaultAttachmentStorage
): Promise<{ deletedBugId: string; issueKey: string }> => {
  const pool = getReadyPool();
  const client = await pool.connect();
  let storageKeysToDelete: string[] = [];

  try {
    await client.query('BEGIN');

    const bugRes = await client.query<{
      id: string;
      issue_key: string;
      reporter_id: string | null;
    }>(
      `
      SELECT id, issue_key, reporter_id
      FROM bug_reports
      WHERE id = $1
        AND workspace_id = $2
        AND project_id = $3
        AND deleted_at IS NULL
      FOR UPDATE
      `,
      [bugId, workspaceId, projectId]
    );

    if (bugRes.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const target = bugRes.rows[0];
    const isAuthorized =
      effectiveRole === 'lead' || target.reporter_id === actorUserId;
    if (!isAuthorized) {
      throw new AppError(
        'Only the bug reporter or a project lead can delete this bug report.',
        403
      );
    }

    const attachmentRes = await client.query<{
      storage_provider: string;
      storage_key: string;
    }>(
      `
      SELECT storage_provider, storage_key
      FROM bug_attachments
      WHERE bug_report_id = $1 AND workspace_id = $2
      `,
      [bugId, workspaceId]
    );

    storageKeysToDelete = attachmentRes.rows
      .filter((r) => r.storage_provider === storageProvider.providerName)
      .map((r) => r.storage_key);

    await client.query(
      `
      DELETE FROM bug_attachments
      WHERE bug_report_id = $1 AND workspace_id = $2
      `,
      [bugId, workspaceId]
    );

    await client.query(
      `
      UPDATE bug_reports
      SET deleted_at = NOW()
      WHERE id = $1 AND workspace_id = $2 AND project_id = $3
      `,
      [bugId, workspaceId, projectId]
    );

    await client.query('COMMIT');

    for (const key of storageKeysToDelete) {
      await storageProvider.delete(key).catch(() => {
        // Storage cleanup failures after DB commit must not invalidate soft-delete
      });
    }

    return {
      deletedBugId: target.id,
      issueKey: target.issue_key,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};
