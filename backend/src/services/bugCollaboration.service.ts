import fs from 'fs';
import { PoolClient } from 'pg';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { ProjectRole } from '../middleware/authorize';
import {
  AttachmentStorageProvider,
  defaultAttachmentStorage,
  inspectAndValidateEvidenceBuffer,
  StorageProviderName,
} from '../storage/attachmentStorage';
import { AppError } from '../utils/AppError';
import {
  BugActivityItem,
  BugUserSummary,
  recordBugActivity,
} from './bug.service';
import {
  CreateBugCommentInput,
  CreateChecklistItemInput,
  UpdateBugCommentInput,
  UpdateChecklistItemInput,
} from '../validators/bugCollaboration.validator';

export interface BugCommentItem {
  id: string;
  bugReportId: string;
  parentCommentId: string | null;
  body: string;
  author: BugUserSummary | null;
  editedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BugAttachmentItem {
  id: string;
  workspaceId: string;
  bugReportId: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  storageProvider: StorageProviderName;
  checksumSha256: string | null;
  uploadedBy: BugUserSummary | null;
  createdAt: string;
}

export interface BugChecklistItem {
  id: string;
  bugReportId: string;
  title: string;
  position: number;
  isCompleted: boolean;
  completedBy: BugUserSummary | null;
  completedAt: string | null;
  createdBy: BugUserSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface BugChecklistSummary {
  total: number;
  completed: number;
}

export interface BugChecklistResponseData {
  items: BugChecklistItem[];
  summary: BugChecklistSummary;
}

interface CommentRow {
  id: string;
  bug_report_id: string;
  parent_comment_id: string | null;
  body: string;
  author_id: string | null;
  author_email: string | null;
  author_full_name: string | null;
  author_initials: string | null;
  author_avatar_color: string | null;
  edited_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface AttachmentRow {
  id: string;
  workspace_id: string;
  bug_report_id: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: string | number;
  storage_provider: StorageProviderName;
  storage_key: string;
  checksum_sha256: string | null;
  uploaded_by: string | null;
  uploader_email: string | null;
  uploader_full_name: string | null;
  uploader_initials: string | null;
  uploader_avatar_color: string | null;
  created_at: Date | string;
}

interface ChecklistRow {
  id: string;
  bug_report_id: string;
  title: string;
  position: number;
  is_completed: boolean;
  completed_by: string | null;
  completed_by_email: string | null;
  completed_by_full_name: string | null;
  completed_by_initials: string | null;
  completed_by_avatar_color: string | null;
  completed_at: Date | string | null;
  created_by: string | null;
  created_by_email: string | null;
  created_by_full_name: string | null;
  created_by_initials: string | null;
  created_by_avatar_color: string | null;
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

const toIso = (val: Date | string): string =>
  val instanceof Date ? val.toISOString() : new Date(val).toISOString();

const toIsoOrNull = (val: Date | string | null): string | null =>
  val === null ? null : toIso(val);

const mapUserSummary = (
  id: string | null,
  email: string | null,
  fullName: string | null,
  initials: string | null,
  avatarColor: string | null
): BugUserSummary | null =>
  id && email && fullName && initials
    ? { id, email, fullName, initials, avatarColor }
    : null;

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

const ensureActiveBugExists = async (
  runner: Pick<PoolClient, 'query'>,
  bugId: string,
  workspaceId: string,
  projectId: string,
  forUpdate = false
): Promise<void> => {
  const lockClause = forUpdate ? 'FOR UPDATE' : '';
  const res = await runner.query<{ id: string }>(
    `
    SELECT id
    FROM bug_reports
    WHERE id = $1
      AND workspace_id = $2
      AND project_id = $3
      AND deleted_at IS NULL
    ${lockClause}
    `,
    [bugId, workspaceId, projectId]
  );
  if (res.rows.length === 0) {
    throw new AppError('Bug report not found.', 404);
  }
};

const mapCommentRow = (row: CommentRow): BugCommentItem => ({
  id: row.id,
  bugReportId: row.bug_report_id,
  parentCommentId: row.parent_comment_id,
  body: row.body,
  author: mapUserSummary(
    row.author_id,
    row.author_email,
    row.author_full_name,
    row.author_initials,
    row.author_avatar_color
  ),
  editedAt: toIsoOrNull(row.edited_at),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const mapAttachmentRow = (row: AttachmentRow): BugAttachmentItem => ({
  id: row.id,
  workspaceId: row.workspace_id,
  bugReportId: row.bug_report_id,
  fileName: row.file_name,
  mimeType: row.mime_type,
  fileSizeBytes: Number(row.file_size_bytes),
  storageProvider: row.storage_provider,
  checksumSha256: row.checksum_sha256,
  uploadedBy: mapUserSummary(
    row.uploaded_by,
    row.uploader_email,
    row.uploader_full_name,
    row.uploader_initials,
    row.uploader_avatar_color
  ),
  createdAt: toIso(row.created_at),
});

const mapChecklistRow = (row: ChecklistRow): BugChecklistItem => ({
  id: row.id,
  bugReportId: row.bug_report_id,
  title: row.title,
  position: Number(row.position),
  isCompleted: row.is_completed,
  completedBy: mapUserSummary(
    row.completed_by,
    row.completed_by_email,
    row.completed_by_full_name,
    row.completed_by_initials,
    row.completed_by_avatar_color
  ),
  completedAt: toIsoOrNull(row.completed_at),
  createdBy: mapUserSummary(
    row.created_by,
    row.created_by_email,
    row.created_by_full_name,
    row.created_by_initials,
    row.created_by_avatar_color
  ),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

// =========================================================
// COMMENTS
// =========================================================

export const listBugComments = async (
  bugId: string,
  workspaceId: string,
  projectId: string
): Promise<BugCommentItem[]> => {
  const pool = getReadyPool();
  await ensureActiveBugExists(pool, bugId, workspaceId, projectId);

  const res = await pool.query<CommentRow>(
    `
    SELECT
      bc.id,
      bc.bug_report_id,
      bc.parent_comment_id,
      bc.body,
      bc.author_id,
      u.email AS author_email,
      u.full_name AS author_full_name,
      u.initials AS author_initials,
      u.avatar_color AS author_avatar_color,
      bc.edited_at,
      bc.created_at,
      bc.updated_at
    FROM bug_comments bc
    LEFT JOIN users u ON u.id = bc.author_id
    WHERE bc.bug_report_id = $1
      AND bc.deleted_at IS NULL
    ORDER BY bc.created_at ASC
    `,
    [bugId]
  );

  return res.rows.map(mapCommentRow);
};

export const createBugComment = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  authorUserId: string,
  input: CreateBugCommentInput
): Promise<BugCommentItem> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await ensureActiveBugExists(client, bugId, workspaceId, projectId, true);

    if (input.parentCommentId) {
      const parentRes = await client.query<{ id: string }>(
        `
        SELECT id
        FROM bug_comments
        WHERE id = $1 AND bug_report_id = $2 AND deleted_at IS NULL
        LIMIT 1
        `,
        [input.parentCommentId, bugId]
      );
      if (parentRes.rows.length === 0) {
        throw new AppError('Parent comment not found for this bug.', 404);
      }
    }

    const insertRes = await client.query<{ id: string }>(
      `
      INSERT INTO bug_comments (bug_report_id, author_id, parent_comment_id, body)
      VALUES ($1, $2, $3, $4)
      RETURNING id
      `,
      [bugId, authorUserId, input.parentCommentId ?? null, input.body]
    );
    const commentId = insertRes.rows[0].id;

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: authorUserId,
      eventType: 'comment_added',
      newValue: {
        commentId,
        preview: input.body.slice(0, 120),
      },
    });

    const rowRes = await client.query<CommentRow>(
      `
      SELECT
        bc.id,
        bc.bug_report_id,
        bc.parent_comment_id,
        bc.body,
        bc.author_id,
        u.email AS author_email,
        u.full_name AS author_full_name,
        u.initials AS author_initials,
        u.avatar_color AS author_avatar_color,
        bc.edited_at,
        bc.created_at,
        bc.updated_at
      FROM bug_comments bc
      LEFT JOIN users u ON u.id = bc.author_id
      WHERE bc.id = $1
      `,
      [commentId]
    );

    await client.query('COMMIT');
    return mapCommentRow(rowRes.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const updateBugComment = async (
  bugId: string,
  commentId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  effectiveRole: ProjectRole,
  input: UpdateBugCommentInput
): Promise<BugCommentItem> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await ensureActiveBugExists(client, bugId, workspaceId, projectId);

    const existingRes = await client.query<{ id: string; author_id: string | null }>(
      `
      SELECT id, author_id
      FROM bug_comments
      WHERE id = $1 AND bug_report_id = $2 AND deleted_at IS NULL
      FOR UPDATE
      `,
      [commentId, bugId]
    );

    if (existingRes.rows.length === 0) {
      throw new AppError('Comment not found.', 404);
    }

    const canEdit =
      existingRes.rows[0].author_id === actorUserId || effectiveRole === 'lead';
    if (!canEdit) {
      throw new AppError(
        'Only the comment author or a project lead can edit this comment.',
        403
      );
    }

    await client.query(
      `
      UPDATE bug_comments
      SET body = $1,
          edited_at = NOW()
      WHERE id = $2 AND bug_report_id = $3
      `,
      [input.body, commentId, bugId]
    );

    const rowRes = await client.query<CommentRow>(
      `
      SELECT
        bc.id,
        bc.bug_report_id,
        bc.parent_comment_id,
        bc.body,
        bc.author_id,
        u.email AS author_email,
        u.full_name AS author_full_name,
        u.initials AS author_initials,
        u.avatar_color AS author_avatar_color,
        bc.edited_at,
        bc.created_at,
        bc.updated_at
      FROM bug_comments bc
      LEFT JOIN users u ON u.id = bc.author_id
      WHERE bc.id = $1
      `,
      [commentId]
    );

    await client.query('COMMIT');
    return mapCommentRow(rowRes.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const deleteBugComment = async (
  bugId: string,
  commentId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  effectiveRole: ProjectRole
): Promise<{ deletedCommentId: string }> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await ensureActiveBugExists(client, bugId, workspaceId, projectId);

    const existingRes = await client.query<{ id: string; author_id: string | null }>(
      `
      SELECT id, author_id
      FROM bug_comments
      WHERE id = $1 AND bug_report_id = $2 AND deleted_at IS NULL
      FOR UPDATE
      `,
      [commentId, bugId]
    );

    if (existingRes.rows.length === 0) {
      throw new AppError('Comment not found.', 404);
    }

    const canDelete =
      existingRes.rows[0].author_id === actorUserId || effectiveRole === 'lead';
    if (!canDelete) {
      throw new AppError(
        'Only the comment author or a project lead can delete this comment.',
        403
      );
    }

    await client.query(
      `
      UPDATE bug_comments
      SET deleted_at = NOW()
      WHERE id = $1 AND bug_report_id = $2
      `,
      [commentId, bugId]
    );

    await client.query('COMMIT');
    return { deletedCommentId: commentId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// =========================================================
// EVIDENCE ATTACHMENTS
// =========================================================

export const listBugAttachments = async (
  bugId: string,
  workspaceId: string,
  projectId: string
): Promise<BugAttachmentItem[]> => {
  const pool = getReadyPool();
  await ensureActiveBugExists(pool, bugId, workspaceId, projectId);

  const res = await pool.query<AttachmentRow>(
    `
    SELECT
      ba.id,
      ba.workspace_id,
      ba.bug_report_id,
      ba.file_name,
      ba.mime_type,
      ba.file_size_bytes,
      ba.storage_provider,
      ba.storage_key,
      ba.checksum_sha256,
      ba.uploaded_by,
      u.email AS uploader_email,
      u.full_name AS uploader_full_name,
      u.initials AS uploader_initials,
      u.avatar_color AS uploader_avatar_color,
      ba.created_at
    FROM bug_attachments ba
    LEFT JOIN users u ON u.id = ba.uploaded_by
    WHERE ba.bug_report_id = $1
      AND ba.workspace_id = $2
    ORDER BY ba.created_at ASC
    `,
    [bugId, workspaceId]
  );

  return res.rows.map(mapAttachmentRow);
};

export const uploadBugAttachment = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  uploaderUserId: string,
  file: { buffer: Buffer; originalname: string; mimetype: string },
  storageProvider: AttachmentStorageProvider = defaultAttachmentStorage
): Promise<BugAttachmentItem> => {
  const validated = inspectAndValidateEvidenceBuffer(
    file.buffer,
    file.originalname,
    file.mimetype
  );

  const pool = getReadyPool();
  const client = await pool.connect();
  let storedKey: string | null = null;

  try {
    await client.query('BEGIN');
    await ensureActiveBugExists(client, bugId, workspaceId, projectId, true);

    const stored = await storageProvider.save({
      workspaceId,
      projectId,
      bugId,
      extension: validated.extension,
      buffer: file.buffer,
    });
    storedKey = stored.storageKey;

    const insertRes = await client.query<{ id: string }>(
      `
      INSERT INTO bug_attachments (
        workspace_id,
        bug_report_id,
        uploaded_by,
        file_name,
        mime_type,
        file_size_bytes,
        storage_provider,
        storage_key,
        checksum_sha256
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING id
      `,
      [
        workspaceId,
        bugId,
        uploaderUserId,
        validated.sanitizedFileName,
        validated.canonicalMimeType,
        stored.sizeBytes,
        stored.provider,
        stored.storageKey,
        stored.checksumSha256,
      ]
    );
    const attachmentId = insertRes.rows[0].id;

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: uploaderUserId,
      eventType: 'attachment_added',
      newValue: {
        attachmentId,
        fileName: validated.sanitizedFileName,
        mimeType: validated.canonicalMimeType,
        fileSizeBytes: stored.sizeBytes,
      },
    });

    const rowRes = await client.query<AttachmentRow>(
      `
      SELECT
        ba.id,
        ba.workspace_id,
        ba.bug_report_id,
        ba.file_name,
        ba.mime_type,
        ba.file_size_bytes,
        ba.storage_provider,
        ba.storage_key,
        ba.checksum_sha256,
        ba.uploaded_by,
        u.email AS uploader_email,
        u.full_name AS uploader_full_name,
        u.initials AS uploader_initials,
        u.avatar_color AS uploader_avatar_color,
        ba.created_at
      FROM bug_attachments ba
      LEFT JOIN users u ON u.id = ba.uploaded_by
      WHERE ba.id = $1
      `,
      [attachmentId]
    );

    await client.query('COMMIT');
    return mapAttachmentRow(rowRes.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    if (storedKey) {
      await storageProvider.delete(storedKey).catch(() => {
        // Avoid masking original DB failure if cleanup also fails
      });
    }
    throw error;
  } finally {
    client.release();
  }
};

export const openBugAttachmentStream = async (
  bugId: string,
  attachmentId: string,
  workspaceId: string,
  projectId: string,
  storageProvider: AttachmentStorageProvider = defaultAttachmentStorage
): Promise<{
  stream: fs.ReadStream;
  attachment: BugAttachmentItem;
}> => {
  const pool = getReadyPool();
  await ensureActiveBugExists(pool, bugId, workspaceId, projectId);

  const res = await pool.query<AttachmentRow>(
    `
    SELECT
      ba.id,
      ba.workspace_id,
      ba.bug_report_id,
      ba.file_name,
      ba.mime_type,
      ba.file_size_bytes,
      ba.storage_provider,
      ba.storage_key,
      ba.checksum_sha256,
      ba.uploaded_by,
      u.email AS uploader_email,
      u.full_name AS uploader_full_name,
      u.initials AS uploader_initials,
      u.avatar_color AS uploader_avatar_color,
      ba.created_at
    FROM bug_attachments ba
    LEFT JOIN users u ON u.id = ba.uploaded_by
    WHERE ba.id = $1
      AND ba.bug_report_id = $2
      AND ba.workspace_id = $3
    LIMIT 1
    `,
    [attachmentId, bugId, workspaceId]
  );

  if (res.rows.length === 0) {
    throw new AppError('Attachment not found.', 404);
  }

  const row = res.rows[0];
  const stream = await storageProvider.openReadStream(row.storage_key);

  return {
    stream,
    attachment: mapAttachmentRow(row),
  };
};

export const deleteBugAttachment = async (
  bugId: string,
  attachmentId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  effectiveRole: ProjectRole,
  storageProvider: AttachmentStorageProvider = defaultAttachmentStorage
): Promise<{ deletedAttachmentId: string }> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await ensureActiveBugExists(client, bugId, workspaceId, projectId);

    const existingRes = await client.query<{
      id: string;
      uploaded_by: string | null;
      storage_provider: StorageProviderName;
      storage_key: string;
    }>(
      `
      SELECT id, uploaded_by, storage_provider, storage_key
      FROM bug_attachments
      WHERE id = $1
        AND bug_report_id = $2
        AND workspace_id = $3
      FOR UPDATE
      `,
      [attachmentId, bugId, workspaceId]
    );

    if (existingRes.rows.length === 0) {
      throw new AppError('Attachment not found.', 404);
    }

    const row = existingRes.rows[0];
    const canDelete =
      row.uploaded_by === actorUserId || effectiveRole === 'lead';
    if (!canDelete) {
      throw new AppError(
        'Only the attachment uploader or a project lead can delete this attachment.',
        403
      );
    }

    await client.query(
      `
      DELETE FROM bug_attachments
      WHERE id = $1 AND bug_report_id = $2 AND workspace_id = $3
      `,
      [attachmentId, bugId, workspaceId]
    );

    await client.query('COMMIT');

    if (row.storage_provider === storageProvider.providerName) {
      await storageProvider.delete(row.storage_key).catch(() => {
        // DB deletion already committed safely
      });
    }

    return { deletedAttachmentId: attachmentId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// =========================================================
// CHECKLISTS
// =========================================================

const fetchChecklistItemsWithRunner = async (
  runner: Pick<PoolClient, 'query'>,
  bugId: string
): Promise<BugChecklistResponseData> => {
  const res = await runner.query<ChecklistRow>(
    `
    SELECT
      bci.id,
      bci.bug_report_id,
      bci.title,
      bci.position,
      bci.is_completed,
      bci.completed_by,
      cb.email AS completed_by_email,
      cb.full_name AS completed_by_full_name,
      cb.initials AS completed_by_initials,
      cb.avatar_color AS completed_by_avatar_color,
      bci.completed_at,
      bci.created_by,
      cr.email AS created_by_email,
      cr.full_name AS created_by_full_name,
      cr.initials AS created_by_initials,
      cr.avatar_color AS created_by_avatar_color,
      bci.created_at,
      bci.updated_at
    FROM bug_checklist_items bci
    LEFT JOIN users cb ON cb.id = bci.completed_by
    LEFT JOIN users cr ON cr.id = bci.created_by
    WHERE bci.bug_report_id = $1
    ORDER BY bci.position ASC, bci.created_at ASC
    `,
    [bugId]
  );

  const items = res.rows.map(mapChecklistRow);
  return {
    items,
    summary: {
      total: items.length,
      completed: items.filter((item) => item.isCompleted).length,
    },
  };
};

export const listBugChecklistItems = async (
  bugId: string,
  workspaceId: string,
  projectId: string
): Promise<BugChecklistResponseData> => {
  const pool = getReadyPool();
  await ensureActiveBugExists(pool, bugId, workspaceId, projectId);
  return fetchChecklistItemsWithRunner(pool, bugId);
};

export const createBugChecklistItem = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  input: CreateChecklistItemInput
): Promise<BugChecklistResponseData> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await ensureActiveBugExists(client, bugId, workspaceId, projectId, true);

    const posRes = await client.query<{ next_pos: number }>(
      `
      SELECT COALESCE(MAX(position), 0) + 1 AS next_pos
      FROM bug_checklist_items
      WHERE bug_report_id = $1
      `,
      [bugId]
    );
    const nextPos = Number(posRes.rows[0]?.next_pos ?? 1);

    await client.query(
      `
      INSERT INTO bug_checklist_items (bug_report_id, title, position, created_by)
      VALUES ($1, $2, $3, $4)
      `,
      [bugId, input.title, nextPos, actorUserId]
    );

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: actorUserId,
      eventType: 'checklist_updated',
      newValue: { action: 'added', title: input.title },
    });

    const data = await fetchChecklistItemsWithRunner(client, bugId);
    await client.query('COMMIT');
    return data;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const updateBugChecklistItem = async (
  bugId: string,
  itemId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  input: UpdateChecklistItemInput
): Promise<BugChecklistResponseData> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await ensureActiveBugExists(client, bugId, workspaceId, projectId);

    const currentRes = await client.query<{
      id: string;
      title: string;
      is_completed: boolean;
    }>(
      `
      SELECT id, title, is_completed
      FROM bug_checklist_items
      WHERE id = $1 AND bug_report_id = $2
      FOR UPDATE
      `,
      [itemId, bugId]
    );

    if (currentRes.rows.length === 0) {
      throw new AppError('Checklist item not found.', 404);
    }

    const current = currentRes.rows[0];
    const nextTitle = input.title !== undefined ? input.title : current.title;
    const nextCompleted =
      input.isCompleted !== undefined ? input.isCompleted : current.is_completed;

    if (nextCompleted) {
      await client.query(
        `
        UPDATE bug_checklist_items
        SET title = $1,
            is_completed = TRUE,
            completed_by = CASE
              WHEN is_completed = FALSE THEN $2
              ELSE COALESCE(completed_by, $2)
            END,
            completed_at = CASE
              WHEN is_completed = FALSE THEN NOW()
              ELSE COALESCE(completed_at, NOW())
            END
        WHERE id = $3 AND bug_report_id = $4
        `,
        [nextTitle, actorUserId, itemId, bugId]
      );
    } else {
      await client.query(
        `
        UPDATE bug_checklist_items
        SET title = $1,
            is_completed = FALSE,
            completed_by = NULL,
            completed_at = NULL
        WHERE id = $2 AND bug_report_id = $3
        `,
        [nextTitle, itemId, bugId]
      );
    }

    const actionLabel =
      input.isCompleted !== undefined
        ? input.isCompleted
          ? 'completed'
          : 'reopened'
        : 'edited';

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: actorUserId,
      eventType: 'checklist_updated',
      newValue: {
        action: actionLabel,
        itemId,
        title: nextTitle,
        isCompleted: nextCompleted,
      },
    });

    const data = await fetchChecklistItemsWithRunner(client, bugId);
    await client.query('COMMIT');
    return data;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const deleteBugChecklistItem = async (
  bugId: string,
  itemId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string
): Promise<BugChecklistResponseData> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await ensureActiveBugExists(client, bugId, workspaceId, projectId, true);

    const existingRes = await client.query<{ id: string; title: string }>(
      `
      SELECT id, title
      FROM bug_checklist_items
      WHERE bug_report_id = $1
      ORDER BY position ASC, created_at ASC
      FOR UPDATE
      `,
      [bugId]
    );

    const target = existingRes.rows.find((row) => row.id === itemId);
    if (!target) {
      throw new AppError('Checklist item not found.', 404);
    }

    await client.query(
      `
      DELETE FROM bug_checklist_items
      WHERE id = $1 AND bug_report_id = $2
      `,
      [itemId, bugId]
    );

    const remainingIds = existingRes.rows
      .map((r) => r.id)
      .filter((id) => id !== itemId);

    for (let i = 0; i < remainingIds.length; i += 1) {
      await client.query(
        `
        UPDATE bug_checklist_items
        SET position = $1
        WHERE id = $2 AND bug_report_id = $3
        `,
        [i + 1, remainingIds[i], bugId]
      );
    }

    await recordBugActivity(client, {
      workspaceId,
      projectId,
      bugReportId: bugId,
      actorId: actorUserId,
      eventType: 'checklist_updated',
      newValue: { action: 'deleted', itemId, title: target.title },
    });

    const data = await fetchChecklistItemsWithRunner(client, bugId);
    await client.query('COMMIT');
    return data;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// =========================================================
// ACTIVITY TIMELINE
// =========================================================

export const listBugActivityEvents = async (
  bugId: string,
  workspaceId: string,
  projectId: string
): Promise<BugActivityItem[]> => {
  const pool = getReadyPool();
  await ensureActiveBugExists(pool, bugId, workspaceId, projectId);

  const res = await pool.query<ActivityRow>(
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
    LEFT JOIN users u ON u.id = bae.actor_id
    WHERE bae.bug_report_id = $1
      AND bae.workspace_id = $2
      AND bae.project_id = $3
    ORDER BY bae.created_at ASC
    LIMIT 200
    `,
    [bugId, workspaceId, projectId]
  );

  return res.rows.map((row) => ({
    id: row.id,
    eventType: row.event_type,
    fieldName: row.field_name,
    oldValue: row.old_value,
    newValue: row.new_value,
    actor: mapUserSummary(
      row.actor_id,
      row.actor_email,
      row.actor_full_name,
      row.actor_initials,
      row.actor_avatar_color
    ),
    createdAt: toIso(row.created_at),
  }));
};
