import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { registerUser } from '../services/auth.service';
import {
  addReproStep,
  createBugReport,
  recordBugActivity,
  updateBugReport,
  updateBugStatus,
} from '../services/bug.service';
import {
  createBugChecklistItem,
  createBugComment,
} from '../services/bugCollaboration.service';
import { createProject } from '../services/project.service';
import { updateBugSchema } from '../validators/bug.validator';
import {
  alignToOneMinuteWindowUtc,
  backfillHistoricalAnalytics,
  DEFAULT_ANALYTICS_WORKER_NAME,
  drainAvailableAnalyticsBatches,
  extractCreationSeverity,
  isSeverityEscalation,
  processAnalyticsBatch,
} from '../services/streamAnalyticsWorker.service';
import { createWorkspace } from '../services/workspace.service';

const run = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalNodeEnv = process.env.NODE_ENV;
  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }
  process.env.NODE_ENV = 'test';

  const pool = getDbPool();
  assert(pool, 'PostgreSQL pool must be initialized');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const suffix = crypto.randomBytes(4).toString('hex');
  const testWorkerName = `test_analytics_worker_${suffix}`;
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  try {
    // ---------------------------------------------------------
    // 1. Unit checks: 1-minute UTC window boundaries & escalation logic
    // ---------------------------------------------------------
    const w1a = alignToOneMinuteWindowUtc('2026-12-20T10:00:00.000Z');
    const w1b = alignToOneMinuteWindowUtc('2026-12-20T10:00:59.999Z');
    const w2 = alignToOneMinuteWindowUtc('2026-12-20T10:01:00.000Z');
    assert.strictEqual(w1a.windowStartIso, '2026-12-20T10:00:00.000Z');
    assert.strictEqual(w1a.windowEndIso, '2026-12-20T10:01:00.000Z');
    assert.strictEqual(w1b.windowStartIso, w1a.windowStartIso);
    assert.strictEqual(w2.windowStartIso, '2026-12-20T10:01:00.000Z');
    assert.strictEqual(w2.windowEndIso, '2026-12-20T10:02:00.000Z');

    assert.strictEqual(
      isSeverityEscalation({ severity: 'low' }, { severity: 'medium' }),
      true
    );
    assert.strictEqual(
      isSeverityEscalation({ severity: 'medium' }, { severity: 'critical' }),
      true
    );
    assert.strictEqual(
      isSeverityEscalation({ severity: 'high' }, { severity: 'medium' }),
      false
    );
    assert.strictEqual(
      isSeverityEscalation({ severity: 'high' }, { severity: 'high' }),
      false
    );
    assert.strictEqual(isSeverityEscalation(null, { severity: 'high' }), false);
    assert.strictEqual(
      isSeverityEscalation({ severity: 'unknown' }, { severity: 'critical' }),
      false
    );
    console.log('✓ 1. One-minute UTC boundaries and severity escalation logic verified');

    // Setup test users, isolated workspaces & projects
    const owner = await registerUser(
      {
        email: `p9-owner-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase9 Owner',
      },
      {},
      pool
    );
    const memberUnassigned = await registerUser(
      {
        email: `p9-member-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase9 Member',
      },
      {},
      pool
    );
    const viewer = await registerUser(
      {
        email: `p9-viewer-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase9 Viewer',
      },
      {},
      pool
    );
    const outsider = await registerUser(
      {
        email: `p9-outsider-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase9 Outsider',
      },
      {},
      pool
    );
    createdUserIds.push(
      owner.user.id,
      memberUnassigned.user.id,
      viewer.user.id,
      outsider.user.id
    );

    const ws1 = await createWorkspace(
      owner.user.id,
      { name: `Analytics WS1 ${suffix}`, region: 'us-east-1' },
      pool
    );
    const ws2 = await createWorkspace(
      outsider.user.id,
      { name: `Analytics WS2 ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws1.id, ws2.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', NOW()), ($1, $3, 'viewer', NOW())`,
      [ws1.id, memberUnassigned.user.id, viewer.user.id]
    );

    const proj1 = await createProject(ws1.id, owner.user.id, 'owner', {
      name: 'Stream Alpha',
      issuePrefix: 'STA',
      environment: 'production',
      healthStatus: 'healthy',
    });
    const projArchived = await createProject(ws1.id, owner.user.id, 'owner', {
      name: 'Stream Archived',
      issuePrefix: 'ARC',
      environment: 'staging',
      healthStatus: 'healthy',
    });
    const proj2 = await createProject(ws2.id, outsider.user.id, 'owner', {
      name: 'Stream Beta',
      issuePrefix: 'STB',
      environment: 'staging',
      healthStatus: 'healthy',
    });

    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'viewer')`,
      [ws1.id, proj1.id, viewer.user.id]
    );

    // Clear any leftover unprocessed events first using the real default worker so checkpoint is current
    await drainAvailableAnalyticsBatches({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    });

    // Empty batch behavior
    const emptyBatch = await processAnalyticsBatch({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    });
    assert.strictEqual(emptyBatch.acquiredLock, true);
    assert.strictEqual(emptyBatch.fetchedCount, 0);
    assert.strictEqual(emptyBatch.processedCount, 0);
    console.log('✓ 2. Empty batch and checkpoint idle update verified');

    // ---------------------------------------------------------
    // 2. Real bug mutations -> activity events + rollback failure recovery test
    // ---------------------------------------------------------
    const bug1 = await createBugReport(proj1.id, ws1.id, owner.user.id, {
      title: 'Race condition on checkout retry',
      description: 'Duplicate charges submitted under timeout',
      severity: 'low',
      priority: 'medium',
      reproductionSteps: [],
    });

    // Verify rollback atomicity when a failure happens mid-batch
    let rollbackErrored = false;
    try {
      await processAnalyticsBatch({
        pool,
        workerName: DEFAULT_ANALYTICS_WORKER_NAME,
        beforeCommitTestHook: () => {
          throw new Error('Simulated mid-batch failure postgres://user:secret@host/db');
        },
      });
    } catch {
      rollbackErrored = true;
    }
    assert.strictEqual(rollbackErrored, true);

    const cpAfterError = await pool.query<{ last_error: string | null }>(
      `SELECT last_error FROM analytics_worker_checkpoints WHERE worker_name = $1`,
      [DEFAULT_ANALYTICS_WORKER_NAME]
    );
    assert(cpAfterError.rows[0]?.last_error);
    assert(!cpAfterError.rows[0].last_error!.includes('secret'));

    const rowsAfterRollback = await pool.query(
      `SELECT 1 FROM analytics_tumbling_windows_1m WHERE project_id = $1`,
      [proj1.id]
    );
    assert.strictEqual(rowsAfterRollback.rows.length, 0);

    // Emit severity escalation (low -> high), severity downgrade (high -> medium),
    // priority change (medium -> urgent), comment, checklist, repro step, resolve, reopen, reproduction_executed
    await updateBugReport(
      bug1.id,
      ws1.id,
      proj1.id,
      owner.user.id,
      updateBugSchema.parse({
        severity: 'high',
        priority: 'urgent',
      })
    );
    await updateBugReport(
      bug1.id,
      ws1.id,
      proj1.id,
      owner.user.id,
      updateBugSchema.parse({
        severity: 'medium',
      })
    );
    await createBugComment(bug1.id, ws1.id, proj1.id, owner.user.id, {
      body: 'Reproduced under 300ms throttle.',
    });
    await createBugChecklistItem(bug1.id, ws1.id, proj1.id, owner.user.id, {
      title: 'Verify idempotency key',
    });
    await addReproStep(bug1.id, ws1.id, proj1.id, owner.user.id, {
      instruction: 'Click Submit twice rapidly',
    });
    await updateBugStatus(bug1.id, ws1.id, proj1.id, owner.user.id, 'resolved');
    await updateBugStatus(bug1.id, ws1.id, proj1.id, owner.user.id, 'open');

    // Direct activity events including reproduction_executed (passed, failed, malformed metadata)
    const txClient = await pool.connect();
    try {
      await recordBugActivity(txClient, {
        workspaceId: ws1.id,
        projectId: proj1.id,
        bugReportId: bug1.id,
        actorId: owner.user.id,
        eventType: 'reproduction_executed',
        newValue: { outcome: 'completed', status: 'passed' },
      });
      await recordBugActivity(txClient, {
        workspaceId: ws1.id,
        projectId: proj1.id,
        bugReportId: bug1.id,
        actorId: owner.user.id,
        eventType: 'reproduction_executed',
        newValue: { outcome: 'assertion_failed', status: 'failed' },
      });
      await recordBugActivity(txClient, {
        workspaceId: ws1.id,
        projectId: proj1.id,
        bugReportId: bug1.id,
        actorId: owner.user.id,
        eventType: 'reproduction_executed',
        newValue: { strangeField: 123 }, // invalid/unknown outcome metadata must not crash worker
      });
    } finally {
      txClient.release();
    }

    // Create event in isolated ws2 + archived project so cross-tenant isolation is also tested
    const bugWs2 = await createBugReport(proj2.id, ws2.id, outsider.user.id, {
      title: 'WS2 isolated bug',
      severity: 'critical',
      priority: 'urgent',
      reproductionSteps: [],
    });
    const bugArch = await createBugReport(projArchived.id, ws1.id, owner.user.id, {
      title: 'Archived proj bug',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });
    assert(bugWs2.id && bugArch.id);

    // ---------------------------------------------------------
    // 3. Concurrency lock check & full processing
    // ---------------------------------------------------------
    let concurrentCheckPromise: Promise<any> | null = null;
    const lockedRunPromise = processAnalyticsBatch({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
      beforeCommitTestHook: async () => {
        // Trigger second worker while first transaction holds pg_try_advisory_xact_lock
        concurrentCheckPromise = processAnalyticsBatch({
          pool,
          workerName: DEFAULT_ANALYTICS_WORKER_NAME,
        });
        await concurrentCheckPromise;
      },
    });
    const firstBatch = await lockedRunPromise;
    assert.strictEqual(firstBatch.acquiredLock, true);
    assert(firstBatch.processedCount > 0);
    const secondConcurrentResult = await concurrentCheckPromise!;
    assert.strictEqual(secondConcurrentResult.acquiredLock, false);
    assert.strictEqual(secondConcurrentResult.processedCount, 0);

    await drainAvailableAnalyticsBatches({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    });
    console.log('✓ 3. Rollback recovery, concurrent advisory lock, and event processing verified');

    // Verify exact window metrics for proj1 before lookback / duplicate / late tests
    const proj1SumBeforeDup = await pool.query<{
      bugs_created: number;
      bugs_resolved: number;
      bugs_reopened: number;
      severity_changes: number;
      severity_escalations: number;
      priority_changes: number;
      comments_added: number;
      checklist_updates: number;
      reproduction_updates: number;
      reproduction_executions: number;
      reproduction_passed: number;
      reproduction_failed: number;
    }>(
      `
      SELECT
        SUM(bugs_created)::int AS bugs_created,
        SUM(bugs_resolved)::int AS bugs_resolved,
        SUM(bugs_reopened)::int AS bugs_reopened,
        SUM(severity_changes)::int AS severity_changes,
        SUM(severity_escalations)::int AS severity_escalations,
        SUM(priority_changes)::int AS priority_changes,
        SUM(comments_added)::int AS comments_added,
        SUM(checklist_updates)::int AS checklist_updates,
        SUM(reproduction_updates)::int AS reproduction_updates,
        SUM(reproduction_executions)::int AS reproduction_executions,
        SUM(reproduction_passed)::int AS reproduction_passed,
        SUM(reproduction_failed)::int AS reproduction_failed
      FROM analytics_tumbling_windows_1m
      WHERE workspace_id = $1 AND project_id = $2
      `,
      [ws1.id, proj1.id]
    );
    const m = proj1SumBeforeDup.rows[0];
    assert.strictEqual(m.bugs_created, 1);
    assert.strictEqual(m.bugs_resolved, 1);
    assert.strictEqual(m.bugs_reopened, 1);
    assert.strictEqual(m.severity_changes, 2);
    assert.strictEqual(m.severity_escalations, 1); // low->high counted; high->medium NOT counted
    assert.strictEqual(m.priority_changes, 1);
    assert.strictEqual(m.comments_added, 1);
    assert.strictEqual(m.checklist_updates, 1);
    assert.strictEqual(m.reproduction_updates, 1);
    assert.strictEqual(m.reproduction_executions, 3);
    assert.strictEqual(m.reproduction_passed, 1);
    assert.strictEqual(m.reproduction_failed, 1);

    // ---------------------------------------------------------
    // 4. Late-arriving / out-of-order event & idempotent duplicate prevention
    // ---------------------------------------------------------
    // Insert a backdated event 90 seconds earlier (inside 300s lookback window, previous minute bucket)
    const lateTimestamp = new Date(Date.now() - 90_000).toISOString();
    const lateBucket = alignToOneMinuteWindowUtc(lateTimestamp);
    await pool.query(
      `
      INSERT INTO bug_activity_events (
        workspace_id, project_id, bug_report_id, actor_id,
        event_type, field_name, old_value, new_value, created_at
      )
      VALUES ($1, $2, $3, $4, 'severity_changed', 'severity', '{"severity":"medium"}', '{"severity":"critical"}', $5::timestamptz)
      `,
      [ws1.id, proj1.id, bug1.id, owner.user.id, lateTimestamp]
    );

    const lateBatch = await processAnalyticsBatch({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    });
    assert.strictEqual(lateBatch.processedCount, 1);

    // Re-running with wide lookback over already-processed events must be strict 0-delta idempotent
    const replayBatch = await processAnalyticsBatch({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
      lookbackSeconds: 86400,
    });
    assert.strictEqual(replayBatch.processedCount, 0);

    const lateWindowCheck = await pool.query<{ severity_escalations: number }>(
      `
      SELECT severity_escalations
      FROM analytics_tumbling_windows_1m
      WHERE workspace_id = $1 AND project_id = $2 AND window_start = $3::timestamptz
      `,
      [ws1.id, proj1.id, lateBucket.windowStartIso]
    );
    assert.strictEqual(lateWindowCheck.rows[0]?.severity_escalations, 1);
    console.log('✓ 4. Late out-of-order event handling & duplicate prevention verified');

    // Dedicated restart recovery check with separate checkpoint
    const restartRun1 = await processAnalyticsBatch({
      pool,
      workerName: testWorkerName,
      batchSize: 5,
    });
    assert.strictEqual(restartRun1.acquiredLock, true);
    assert.strictEqual(restartRun1.processedCount, 0); // already in analytics_processed_events
    console.log('✓ 5. Worker checkpoint restart & exact-once processing verified');

    // ---------------------------------------------------------
    // 5. Backend Analytics API & RBAC / Isolation Tests
    // ---------------------------------------------------------
    await pool.query(`UPDATE projects SET archived_at = NOW() WHERE id = $1`, [
      projArchived.id,
    ]);

    const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` });

    // Unauthenticated rejected (401)
    const unauthWsRes = await fetch(`${apiUrl}/api/workspaces/${ws1.id}/analytics`);
    assert.strictEqual(unauthWsRes.status, 401);

    // Outsider rejected from ws1 analytics (403)
    const outsiderRes = await fetch(`${apiUrl}/api/workspaces/${ws1.id}/analytics`, {
      headers: authHeader(outsider.accessToken),
    });
    assert.strictEqual(outsiderRes.status, 403);

    // Unassigned workspace member rejected from project-specific analytics (403)
    const unassignedProjRes = await fetch(`${apiUrl}/api/projects/${proj1.id}/analytics`, {
      headers: authHeader(memberUnassigned.accessToken),
    });
    assert.strictEqual(unassignedProjRes.status, 403);

    // Archived project rejected cleanly (404)
    const archivedProjRes = await fetch(
      `${apiUrl}/api/projects/${projArchived.id}/analytics`,
      {
        headers: authHeader(owner.accessToken),
      }
    );
    assert.strictEqual(archivedProjRes.status, 404);

    // Cross-workspace project filter rejected (404)
    const crossWsFilterRes = await fetch(
      `${apiUrl}/api/workspaces/${ws1.id}/analytics?projectId=${proj2.id}`,
      {
        headers: authHeader(owner.accessToken),
      }
    );
    assert.strictEqual(crossWsFilterRes.status, 404);

    // Invalid time range & unknown query params rejected (400)
    const badRangeRes = await fetch(
      `${apiUrl}/api/workspaces/${ws1.id}/analytics?range=99d`,
      {
        headers: authHeader(owner.accessToken),
      }
    );
    assert.strictEqual(badRangeRes.status, 400);

    // Workspace analytics excludes archived projArchived and isolated ws2
    const ws1AnalyticsRes = await fetch(
      `${apiUrl}/api/workspaces/${ws1.id}/analytics?range=15m`,
      {
        headers: authHeader(owner.accessToken),
      }
    );
    assert.strictEqual(ws1AnalyticsRes.status, 200);
    const ws1Body = await ws1AnalyticsRes.json();
    assert.strictEqual(ws1Body.status, 'success');
    assert.strictEqual(ws1Body.analytics.scope.range, '15m');
    assert.strictEqual(ws1Body.analytics.scope.windowSizeMinutes, 1);
    assert.strictEqual(ws1Body.analytics.series.length, 15);
    assert.strictEqual(ws1Body.analytics.summary.bugsCreated, 1); // excludes archived bugArch & ws2 bugWs2
    assert.strictEqual(ws1Body.analytics.summary.bugsResolved, 1);
    assert.strictEqual(ws1Body.analytics.summary.bugsReopened, 1);
    assert.strictEqual(ws1Body.analytics.summary.severityEscalations, 2); // 1 in current min + 1 late escalation
    assert.strictEqual(ws1Body.analytics.summary.priorityChanges, 1);
    assert.strictEqual(ws1Body.analytics.summary.collaborationActivity, 3); // 1 comment + 1 checklist + 1 repro
    assert.strictEqual(ws1Body.analytics.summary.reproductionExecutions, 3);
    assert.strictEqual(ws1Body.analytics.summary.reproductionPassed, 1);
    assert.strictEqual(ws1Body.analytics.summary.reproductionFailed, 1);
    assert.strictEqual(ws1Body.analytics.freshness.status, 'healthy');
    assert.strictEqual(ws1Body.analytics.freshness.pendingEvents, 0);

    // Viewer with project access succeeds on GET /api/projects/:projectId/analytics
    const viewerProjRes = await fetch(
      `${apiUrl}/api/projects/${proj1.id}/analytics?range=1h`,
      {
        headers: authHeader(viewer.accessToken),
      }
    );
    assert.strictEqual(viewerProjRes.status, 200);
    const viewerProjBody = await viewerProjRes.json();
    assert.strictEqual(viewerProjBody.analytics.series.length, 60);
    assert.strictEqual(viewerProjBody.analytics.summary.bugsCreated, 1);

    // Verify 24h range returns 1440 1-minute buckets
    const res24h = await fetch(`${apiUrl}/api/projects/${proj1.id}/analytics?range=24h`, {
      headers: authHeader(owner.accessToken),
    });
    assert.strictEqual(res24h.status, 200);
    const body24h = await res24h.json();
    assert.strictEqual(body24h.analytics.series.length, 1440);

    // Create a pending unprocessed event -> freshness reports pendingEvents === 1
    await createBugComment(bug1.id, ws1.id, proj1.id, owner.user.id, {
      body: 'Pending lag visibility check comment',
    });
    const pendingFreshnessRes = await fetch(
      `${apiUrl}/api/projects/${proj1.id}/analytics?range=15m`,
      {
        headers: authHeader(owner.accessToken),
      }
    );
    assert.strictEqual(pendingFreshnessRes.status, 200);
    const pendingFreshnessBody = await pendingFreshnessRes.json();
    assert.strictEqual(pendingFreshnessBody.analytics.freshness.pendingEvents, 1);
    assert(pendingFreshnessBody.analytics.freshness.oldestPendingAt);

    console.log('✓ 6. Backend analytics RBAC, isolation, validation, and freshness verified');

    // ---------------------------------------------------------
    // 7. Severity-wise creation accuracy, historical backfill & independent SQL reconciliation
    // ---------------------------------------------------------
    assert.strictEqual(extractCreationSeverity({ severity: 'CRITICAL' }), 'critical');
    assert.strictEqual(extractCreationSeverity({ severity: 'High' }), 'high');
    assert.strictEqual(extractCreationSeverity({ severity: 'medium' }), 'medium');
    assert.strictEqual(extractCreationSeverity({ severity: 'low' }), 'low');
    assert.strictEqual(extractCreationSeverity({ severity: 'unknown' }), null);

    // Confirm bug1 severity edits (low -> high -> medium -> critical) did NOT alter creation severity
    assert.strictEqual(ws1Body.analytics.summary.bugsCreated, 1);
    assert.strictEqual(ws1Body.analytics.summary.bugsCreatedLow, 1);
    assert.strictEqual(ws1Body.analytics.summary.bugsCreatedMedium, 0);
    assert.strictEqual(ws1Body.analytics.summary.bugsCreatedHigh, 0);
    assert.strictEqual(ws1Body.analytics.summary.bugsCreatedCritical, 0);

    // Create additional project & bugs across all severities + explicit attachment event
    const proj1b = await createProject(ws1.id, owner.user.id, 'owner', {
      name: 'Analytics Core UI',
      issuePrefix: 'ACU',
      environment: 'staging',
      healthStatus: 'healthy',
    });
    const bugCrit = await createBugReport(proj1.id, ws1.id, owner.user.id, {
      title: 'Critical auth panic bug',
      severity: 'critical',
      priority: 'urgent',
      reproductionSteps: [],
    });
    const bugHigh = await createBugReport(proj1.id, ws1.id, owner.user.id, {
      title: 'High latency query bug',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });
    const bugMed = await createBugReport(proj1b.id, ws1.id, owner.user.id, {
      title: 'Medium alignment glitch',
      severity: 'medium',
      priority: 'medium',
      reproductionSteps: [],
    });
    await recordBugActivity(pool, {
      workspaceId: ws1.id,
      projectId: proj1b.id,
      bugReportId: bugMed.id,
      actorId: owner.user.id,
      eventType: 'attachment_added',
      newValue: { filename: 'trace.png' },
    });

    // Historical event 2 hours earlier (outside 300s checkpoint lookback!)
    const historicalTs = new Date(Date.now() - 2 * 3600_000).toISOString();
    await pool.query(
      `
      INSERT INTO bug_activity_events (
        workspace_id, project_id, bug_report_id, actor_id,
        event_type, field_name, new_value, created_at
      )
      VALUES ($1, $2, $3, $4, 'comment_added', 'comment', '{"commentId":"hist-1"}', $5::timestamptz)
      `,
      [ws1.id, proj1.id, bugHigh.id, owner.user.id, historicalTs]
    );

    // Normal drain (300s lookback) catches recent events but NOT the 2h-old pre-checkpoint event
    await drainAvailableAnalyticsBatches({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    });
    const beforeBackfillPending = await pool.query<{ cnt: string }>(
      `
      SELECT COUNT(*)::text AS cnt
      FROM bug_activity_events bae
      LEFT JOIN analytics_processed_events ape ON ape.event_id = bae.id
      WHERE bae.workspace_id = $1 AND ape.event_id IS NULL
      `,
      [ws1.id]
    );
    assert.strictEqual(Number(beforeBackfillPending.rows[0]?.cnt ?? 0), 1);

    // Historical backfill processes the missed event and second run is strictly 0
    const backfillRes1 = await backfillHistoricalAnalytics({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
      batchSize: 2,
    });
    assert.strictEqual(backfillRes1.totalProcessed, 1);
    assert.strictEqual(backfillRes1.hitBatchLimit, false);

    const backfillRes2 = await backfillHistoricalAnalytics({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
      batchSize: 2,
    });
    assert.strictEqual(backfillRes2.totalProcessed, 0);

    // Update severity on bugCrit (critical -> low) AFTER backfill -> creation breakdown stays critical: 1
    await updateBugReport(
      bugCrit.id,
      ws1.id,
      proj1.id,
      owner.user.id,
      updateBugSchema.parse({ severity: 'low' })
    );
    await drainAvailableAnalyticsBatches({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    });

    // Independent SQL reconciliation against source bug_activity_events per (workspace, project, 1m window)
    interface IndependentWindowRow {
      workspace_id: string;
      project_id: string;
      window_start: Date;
      bugs_created: number;
      bugs_created_critical: number;
      bugs_created_high: number;
      bugs_created_medium: number;
      bugs_created_low: number;
      bugs_resolved: number;
      bugs_reopened: number;
      status_changes: number;
      severity_changes: number;
      severity_escalations: number;
      priority_changes: number;
      assignee_changes: number;
      comments_added: number;
      attachments_added: number;
      reproduction_updates: number;
      checklist_updates: number;
      reproduction_executions: number;
      reproduction_passed: number;
      reproduction_failed: number;
    }

    const expectedWindowsRes = await pool.query<IndependentWindowRow>(
      `
      SELECT
        bae.workspace_id,
        bae.project_id,
        date_trunc('minute', bae.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS window_start,
        COUNT(*) FILTER (WHERE bae.event_type = 'bug_created')::int AS bugs_created,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'bug_created'
            AND LOWER(TRIM(COALESCE(bae.new_value->>'severity', ''))) = 'critical'
        )::int AS bugs_created_critical,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'bug_created'
            AND LOWER(TRIM(COALESCE(bae.new_value->>'severity', ''))) = 'high'
        )::int AS bugs_created_high,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'bug_created'
            AND LOWER(TRIM(COALESCE(bae.new_value->>'severity', ''))) = 'medium'
        )::int AS bugs_created_medium,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'bug_created'
            AND LOWER(TRIM(COALESCE(bae.new_value->>'severity', ''))) = 'low'
        )::int AS bugs_created_low,
        COUNT(*) FILTER (WHERE bae.event_type = 'bug_resolved')::int AS bugs_resolved,
        COUNT(*) FILTER (WHERE bae.event_type = 'bug_reopened')::int AS bugs_reopened,
        COUNT(*) FILTER (
          WHERE bae.event_type IN ('bug_resolved', 'bug_reopened', 'status_changed')
        )::int AS status_changes,
        COUNT(*) FILTER (WHERE bae.event_type = 'severity_changed')::int AS severity_changes,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'severity_changed'
            AND (
              CASE LOWER(TRIM(COALESCE(bae.new_value->>'severity', '')))
                WHEN 'critical' THEN 4
                WHEN 'high' THEN 3
                WHEN 'medium' THEN 2
                WHEN 'low' THEN 1
                ELSE 0
              END
              >
              CASE LOWER(TRIM(COALESCE(bae.old_value->>'severity', '')))
                WHEN 'critical' THEN 4
                WHEN 'high' THEN 3
                WHEN 'medium' THEN 2
                WHEN 'low' THEN 1
                ELSE 0
              END
            )
            AND LOWER(TRIM(COALESCE(bae.old_value->>'severity', ''))) IN ('low','medium','high','critical')
        )::int AS severity_escalations,
        COUNT(*) FILTER (WHERE bae.event_type = 'priority_changed')::int AS priority_changes,
        COUNT(*) FILTER (WHERE bae.event_type = 'assignee_changed')::int AS assignee_changes,
        COUNT(*) FILTER (WHERE bae.event_type = 'comment_added')::int AS comments_added,
        COUNT(*) FILTER (WHERE bae.event_type = 'attachment_added')::int AS attachments_added,
        COUNT(*) FILTER (WHERE bae.event_type = 'repro_updated')::int AS reproduction_updates,
        COUNT(*) FILTER (WHERE bae.event_type = 'checklist_updated')::int AS checklist_updates,
        COUNT(*) FILTER (WHERE bae.event_type = 'reproduction_executed')::int AS reproduction_executions,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'reproduction_executed'
            AND (
              LOWER(TRIM(COALESCE(bae.new_value->>'outcome', bae.metadata->>'outcome', ''))) = 'completed'
              OR LOWER(TRIM(COALESCE(bae.new_value->>'status', bae.metadata->>'status', ''))) = 'passed'
            )
        )::int AS reproduction_passed,
        COUNT(*) FILTER (
          WHERE bae.event_type = 'reproduction_executed'
            AND (
              LOWER(TRIM(COALESCE(bae.new_value->>'outcome', bae.metadata->>'outcome', ''))) IN ('assertion_failed','execution_failed','timed_out','blocked')
              OR LOWER(TRIM(COALESCE(bae.new_value->>'status', bae.metadata->>'status', ''))) IN ('failed','timed_out','blocked')
            )
        )::int AS reproduction_failed
      FROM bug_activity_events bae
      WHERE bae.workspace_id = ANY($1::uuid[])
      GROUP BY bae.workspace_id, bae.project_id, window_start
      ORDER BY bae.workspace_id, bae.project_id, window_start ASC
      `,
      [[ws1.id, ws2.id]]
    );

    const actualWindowsRes = await pool.query<IndependentWindowRow>(
      `
      SELECT
        workspace_id, project_id, window_start,
        bugs_created, bugs_created_critical, bugs_created_high, bugs_created_medium, bugs_created_low,
        bugs_resolved, bugs_reopened, status_changes, severity_changes, severity_escalations,
        priority_changes, assignee_changes, comments_added, attachments_added,
        reproduction_updates, checklist_updates, reproduction_executions,
        reproduction_passed, reproduction_failed
      FROM analytics_tumbling_windows_1m
      WHERE workspace_id = ANY($1::uuid[])
      ORDER BY workspace_id, project_id, window_start ASC
      `,
      [[ws1.id, ws2.id]]
    );

    assert.strictEqual(actualWindowsRes.rows.length, expectedWindowsRes.rows.length);
    for (let i = 0; i < expectedWindowsRes.rows.length; i += 1) {
      const exp = expectedWindowsRes.rows[i];
      const act = actualWindowsRes.rows[i];
      assert.strictEqual(act.workspace_id, exp.workspace_id);
      assert.strictEqual(act.project_id, exp.project_id);
      assert.strictEqual(
        new Date(act.window_start).toISOString(),
        new Date(exp.window_start).toISOString()
      );
      assert.strictEqual(act.bugs_created, exp.bugs_created);
      assert.strictEqual(act.bugs_created_critical, exp.bugs_created_critical);
      assert.strictEqual(act.bugs_created_high, exp.bugs_created_high);
      assert.strictEqual(act.bugs_created_medium, exp.bugs_created_medium);
      assert.strictEqual(act.bugs_created_low, exp.bugs_created_low);
      assert.strictEqual(act.bugs_resolved, exp.bugs_resolved);
      assert.strictEqual(act.bugs_reopened, exp.bugs_reopened);
      assert.strictEqual(act.status_changes, exp.status_changes);
      assert.strictEqual(act.severity_changes, exp.severity_changes);
      assert.strictEqual(act.severity_escalations, exp.severity_escalations);
      assert.strictEqual(act.priority_changes, exp.priority_changes);
      assert.strictEqual(act.assignee_changes, exp.assignee_changes);
      assert.strictEqual(act.comments_added, exp.comments_added);
      assert.strictEqual(act.attachments_added, exp.attachments_added);
      assert.strictEqual(act.reproduction_updates, exp.reproduction_updates);
      assert.strictEqual(act.checklist_updates, exp.checklist_updates);
      assert.strictEqual(act.reproduction_executions, exp.reproduction_executions);
      assert.strictEqual(act.reproduction_passed, exp.reproduction_passed);
      assert.strictEqual(act.reproduction_failed, exp.reproduction_failed);
    }

    // Verify 24h workspace API reflects all severity totals across non-archived projects
    const ws1FinalRes = await fetch(
      `${apiUrl}/api/workspaces/${ws1.id}/analytics?range=24h`,
      { headers: authHeader(owner.accessToken) }
    );
    assert.strictEqual(ws1FinalRes.status, 200);
    const ws1FinalBody = await ws1FinalRes.json();
    assert.strictEqual(ws1FinalBody.analytics.summary.bugsCreated, 4); // bug1(low), bugCrit(crit), bugHigh(high), bugMed(med)
    assert.strictEqual(ws1FinalBody.analytics.summary.bugsCreatedCritical, 1);
    assert.strictEqual(ws1FinalBody.analytics.summary.bugsCreatedHigh, 1);
    assert.strictEqual(ws1FinalBody.analytics.summary.bugsCreatedMedium, 1);
    assert.strictEqual(ws1FinalBody.analytics.summary.bugsCreatedLow, 1);
    assert.strictEqual(ws1FinalBody.analytics.summary.attachmentsAdded, 1);

    console.log(
      `✓ 7. Severity-wise counts, historical backfill, and independent SQL reconciliation matched across ${expectedWindowsRes.rows.length} windows`
    );
    console.log('ALL_PHASE_9_STREAM_ANALYTICS_BACKEND_TESTS_PASSED');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool
      .query(`DELETE FROM analytics_worker_checkpoints WHERE worker_name = $1`, [
        testWorkerName,
      ])
      .catch(() => undefined);

    if (createdWorkspaceIds.length > 0) {
      await pool.query(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [
        createdWorkspaceIds,
      ]);
    }
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
        createdUserIds,
      ]);
    }
    await closeDbPool();

    if (originalJwtSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
};

run().catch((err) => {
  console.error('testStreamAnalytics failed:', err);
  process.exit(1);
});
