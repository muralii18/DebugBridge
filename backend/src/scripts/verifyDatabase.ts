import assert from 'assert';
import { PoolClient } from 'pg';
import { closeDbPool } from '../config/database';
import { requireConfiguredPool, verifyPostgresVersion } from '../database/migrator';

const EXPECTED_TABLES = [
  'schema_migrations',
  'users',
  'user_sessions',
  'auth_tokens',
  'workspaces',
  'workspace_members',
  'projects',
  'project_members',
  'bug_reports',
  'bug_reproduction_steps',
  'bug_checklist_items',
  'bug_comments',
  'bug_attachments',
  'bug_activity_events',
] as const;

const EXPECTED_FOREIGN_KEYS = [
  'project_members_project_fk',
  'project_members_ws_member_fk',
  'bug_reports_project_fk',
  'bug_reports_assignee_ws_fk',
  'bug_comments_parent_fk',
  'bug_attachments_bug_fk',
  'bug_attachments_comment_fk',
  'bug_activity_bug_fk',
] as const;

const EXPECTED_INDEXES = [
  'users_email_lower_uidx',
  'user_sessions_user_active_idx',
  'workspace_members_ws_role_idx',
  'projects_workspace_active_idx',
  'bug_reports_ws_status_updated_idx',
  'bug_reports_proj_status_sev_idx',
  'bug_comments_bug_created_idx',
  'bug_attachments_comment_idx',
  'bug_activity_ws_created_idx',
] as const;

const expectPgRejection = async (
  client: PoolClient,
  savepointName: string,
  fn: () => Promise<unknown>,
  label: string
): Promise<void> => {
  await client.query(`SAVEPOINT ${savepointName}`);
  let rejected = false;
  try {
    await fn();
  } catch {
    rejected = true;
  } finally {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepointName}`);
    await client.query(`RELEASE SAVEPOINT ${savepointName}`);
  }

  assert.strictEqual(rejected, true, `Expected PostgreSQL to reject: ${label}`);
};

const runVerification = async (): Promise<void> => {
  const pool = requireConfiguredPool();

  // 1. Connectivity & PostgreSQL 15+ Version Check
  await pool.query('SELECT 1');
  console.log('✓ Database connection succeeded');

  const { serverVersion, serverVersionNum } = await verifyPostgresVersion(pool);
  console.log(`✓ PostgreSQL version verified: ${serverVersion} (${serverVersionNum})`);

  const client = await pool.connect();

  try {
    // 2. Verify all 13 application tables + schema_migrations exist
    const tablesRes = await client.query<{ tablename: string }>(
      `SELECT tablename
       FROM pg_tables
       WHERE schemaname = 'public'`
    );
    const existingTables = new Set(tablesRes.rows.map((r) => r.tablename));
    for (const table of EXPECTED_TABLES) {
      assert.ok(existingTables.has(table), `Missing table in public schema: ${table}`);
    }
    console.log(`✓ All ${EXPECTED_TABLES.length} required tables exist (13 schema + schema_migrations)`);

    // 3. Verify applied migration record
    const migRes = await client.query<{ version: string }>(
      `SELECT version FROM schema_migrations WHERE version = $1`,
      ['001']
    );
    assert.strictEqual(migRes.rows.length, 1, 'Migration 001 is not recorded in schema_migrations');
    console.log('✓ schema_migrations contains version 001');

    // 4. Verify critical composite and relational foreign keys exist
    const fkRes = await client.query<{ conname: string }>(
      `SELECT conname
       FROM pg_constraint
       WHERE contype = 'f'
         AND connamespace = 'public'::regnamespace`
    );
    const existingFks = new Set(fkRes.rows.map((r) => r.conname));
    for (const fkName of EXPECTED_FOREIGN_KEYS) {
      assert.ok(existingFks.has(fkName), `Missing foreign key constraint: ${fkName}`);
    }
    console.log(`✓ All ${EXPECTED_FOREIGN_KEYS.length} critical foreign keys verified`);

    // 5. Verify key indexes exist
    const idxRes = await client.query<{ indexname: string }>(
      `SELECT indexname
       FROM pg_indexes
       WHERE schemaname = 'public'`
    );
    const existingIndexes = new Set(idxRes.rows.map((r) => r.indexname));
    for (const idxName of EXPECTED_INDEXES) {
      assert.ok(existingIndexes.has(idxName), `Missing index: ${idxName}`);
    }
    console.log(`✓ All ${EXPECTED_INDEXES.length} core indexes verified`);

    // 6. Behavioral trigger & constraint tests inside a rolled-back transaction
    await client.query('BEGIN');
    try {
      // 6a. Email normalization check
      await expectPgRejection(
        client,
        'sp_email_case',
        () =>
          client.query(
            `INSERT INTO users (email, password_hash, full_name, initials)
             VALUES ($1, $2, $3, $4)`,
            ['MixedCase@DebugBridge.dev', 'hash_1', 'Test User', 'TU']
          ),
        'non-lowercase email'
      );

      const userARes = await client.query<{ id: string; updated_at: string }>(
        `INSERT INTO users (email, password_hash, full_name, initials, updated_at)
         VALUES ($1, $2, $3, $4, NOW() - INTERVAL '1 hour')
         RETURNING id, updated_at::text`,
        ['alice@debugbridge.dev', 'hash_a', 'Alice Engineer', 'AE']
      );
      const userAId = userARes.rows[0].id;
      const initialUpdatedAt = new Date(userARes.rows[0].updated_at).getTime();

      const userBRes = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, full_name, initials)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        ['bob@debugbridge.dev', 'hash_b', 'Bob Builder', 'BB']
      );
      const userBId = userBRes.rows[0].id;

      // 6b. set_updated_at() trigger verification
      const updatedUserRes = await client.query<{ updated_at: string }>(
        `UPDATE users SET full_name = $1 WHERE id = $2 RETURNING updated_at::text`,
        ['Alice Updated', userAId]
      );
      const nextUpdatedAt = new Date(updatedUserRes.rows[0].updated_at).getTime();
      assert.ok(nextUpdatedAt > initialUpdatedAt, 'set_updated_at() did not refresh updated_at');
      console.log('✓ Email normalization & set_updated_at() trigger verified');

      // 6c. Workspaces & workspace_members joined_at constraints
      const wsARes = await client.query<{ id: string }>(
        `INSERT INTO workspaces (name, slug, created_by)
         VALUES ($1, $2, $3) RETURNING id`,
        ['Workspace Alpha', 'ws-alpha-test', userAId]
      );
      const wsAId = wsARes.rows[0].id;

      const wsBRes = await client.query<{ id: string }>(
        `INSERT INTO workspaces (name, slug, created_by)
         VALUES ($1, $2, $3) RETURNING id`,
        ['Workspace Beta', 'ws-beta-test', userBId]
      );
      const wsBId = wsBRes.rows[0].id;

      // Default active membership uses DEFAULT NOW() for joined_at
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role)
         VALUES ($1, $2, $3)`,
        [wsAId, userAId, 'owner']
      );

      // Invited membership with explicit joined_at = NULL succeeds
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
         VALUES ($1, $2, $3, $4, NULL)`,
        [wsBId, userBId, 'owner', 'invited']
      );

      // Invited membership without joined_at = NULL is rejected
      await expectPgRejection(
        client,
        'sp_invited_joined_at',
        () =>
          client.query(
            `INSERT INTO workspace_members (workspace_id, user_id, role, status)
             VALUES ($1, $2, $3, $4)`,
            [wsAId, userBId, 'member', 'invited']
          ),
        'invited membership without explicit joined_at = NULL'
      );
      console.log('✓ workspace_members joined_at default & invited constraints verified');

      // 6d. Projects & cross-workspace relationship rejection
      const projARes = await client.query<{ id: string }>(
        `INSERT INTO projects (workspace_id, name, slug, issue_prefix, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [wsAId, 'Core Telemetry', 'core-telemetry', 'DB', userAId]
      );
      const projAId = projARes.rows[0].id;

      const projBRes = await client.query<{ id: string }>(
        `INSERT INTO projects (workspace_id, name, slug, issue_prefix, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [wsBId, 'Beta Service', 'beta-service', 'BS', userBId]
      );
      const projBId = projBRes.rows[0].id;

      // Project prefix CAN change before any bug exists
      await client.query(`UPDATE projects SET issue_prefix = 'CT' WHERE id = $1`, [projAId]);
      await client.query(`UPDATE projects SET issue_prefix = 'DB' WHERE id = $1`, [projAId]);

      // Adding userB (member of wsB) to projA (in wsA) must fail
      await expectPgRejection(
        client,
        'sp_cross_ws_proj_member',
        () =>
          client.query(
            `INSERT INTO project_members (workspace_id, project_id, user_id)
             VALUES ($1, $2, $3)`,
            [wsAId, projAId, userBId]
          ),
        'project_members cross-workspace membership'
      );

      // Creating a bug with wsA + projB must fail
      await expectPgRejection(
        client,
        'sp_cross_ws_bug',
        () =>
          client.query(
            `INSERT INTO bug_reports (
               workspace_id, project_id, issue_number, issue_key, title, reporter_id
             ) VALUES ($1, $2, 1, 'BS-1', 'Cross-workspace bug', $3)`,
            [wsAId, projBId, userAId]
          ),
        'bug_reports mismatched workspace_id and project_id'
      );

      // 6e. Issue key consistency & atomic counter allocation
      const allocRes = await client.query<{ issue_prefix: string; allocated_number: number }>(
        `UPDATE projects
         SET next_issue_number = next_issue_number + 1
         WHERE id = $1 AND workspace_id = $2
         RETURNING issue_prefix, (next_issue_number - 1) AS allocated_number`,
        [projAId, wsAId]
      );
      const { issue_prefix, allocated_number } = allocRes.rows[0];
      assert.strictEqual(allocated_number, 1);

      // Mismatched prefix rejected by validate_bug_issue_key()
      await expectPgRejection(
        client,
        'sp_bad_issue_key',
        () =>
          client.query(
            `INSERT INTO bug_reports (
               workspace_id, project_id, issue_number, issue_key, title, reporter_id
             ) VALUES ($1, $2, $3, $4, 'Bad key bug', $5)`,
            [wsAId, projAId, allocated_number, `BAD-${allocated_number}`, userAId]
          ),
        'mismatched bug issue_key prefix'
      );

      // Valid atomic bug insertion
      const validIssueKey = `${issue_prefix}-${allocated_number}`;
      const bugARes = await client.query<{ id: string }>(
        `INSERT INTO bug_reports (
           workspace_id, project_id, issue_number, issue_key, title, reporter_id, assignee_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          wsAId,
          projAId,
          allocated_number,
          validIssueKey,
          'Valid telemetry bug',
          userAId,
          userAId,
        ]
      );
      const bugAId = bugARes.rows[0].id;

      const bugBRes = await client.query<{ id: string }>(
        `INSERT INTO bug_reports (
           workspace_id, project_id, issue_number, issue_key, title, reporter_id
         ) VALUES ($1, $2, 1, 'BS-1', 'Beta bug', $3)
         RETURNING id`,
        [wsBId, projBId, userBId]
      );
      const bugBId = bugBRes.rows[0].id;

      // Immutability of issue_prefix once bugs exist
      await expectPgRejection(
        client,
        'sp_immutable_prefix',
        () => client.query(`UPDATE projects SET issue_prefix = 'NEW' WHERE id = $1`, [projAId]),
        'issue_prefix change while bug reports exist'
      );
      console.log('✓ Issue key validation & project issue_prefix immutability verified');

      // 6f. Activity event & attachment integrity
      await expectPgRejection(
        client,
        'sp_bad_activity_fk',
        () =>
          client.query(
            `INSERT INTO bug_activity_events (
               workspace_id, project_id, bug_report_id, actor_id, event_type
             ) VALUES ($1, $2, $3, $4, 'bug_created')`,
            [wsAId, projBId, bugAId, userAId]
          ),
        'bug_activity_events mismatched workspace/project/bug'
      );

      const commentBRes = await client.query<{ id: string }>(
        `INSERT INTO bug_comments (bug_report_id, author_id, body)
         VALUES ($1, $2, 'Comment on Bug B')
         RETURNING id`,
        [bugBId, userBId]
      );
      const commentBId = commentBRes.rows[0].id;

      // Attachment on bugA referencing comment on bugB must fail
      await expectPgRejection(
        client,
        'sp_bad_attachment_comment',
        () =>
          client.query(
            `INSERT INTO bug_attachments (
               workspace_id, bug_report_id, comment_id, uploaded_by,
               file_name, mime_type, file_size_bytes, storage_key
             ) VALUES ($1, $2, $3, $4, 'trace.log', 'text/plain', 128, 'keys/trace.log')`,
            [wsAId, bugAId, commentBId, userAId]
          ),
        'bug_attachments referencing comment from a different bug'
      );
      console.log('✓ Cross-table activity & attachment integrity verified');
    } finally {
      await client.query('ROLLBACK');
    }

    console.log('\nAll PostgreSQL schema & integrity verification checks passed cleanly.');
  } finally {
    client.release();
    await closeDbPool();
  }
};

runVerification().catch((error) => {
  const message = error instanceof Error ? error.message : 'Database verification failed';
  console.error(`[Verification Error] ${message}`);
  process.exitCode = 1;
});
