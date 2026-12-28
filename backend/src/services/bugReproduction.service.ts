import crypto from 'crypto';
import {
  AutomatedBugReproductionEngine,
  AutomationDiagnosticEvent,
  AutomationEngineConfig,
  AutomationError,
  AutomationEvidenceProvider,
  AutomationRunResult,
  AutomationSecurityError,
  AutomationStepInput,
  AutomationStepResult,
  AutomationValidationError,
  getProductionAutomationConfig,
  validateAutomationTargetUrl,
} from '../automation';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import {
  AttachmentStorageProvider,
  defaultAttachmentStorage,
} from '../storage/attachmentStorage';
import { AppError } from '../utils/AppError';
import { BugReproductionRunInput } from '../validators/bug.validator';
import { recordBugActivity } from './bug.service';
import {
  BugAttachmentPersister,
  EvidencePersistenceSummaryStatus,
  PersistedReproductionArtifact,
  RecordingAutomationEvidenceProvider,
  persistReproductionEvidence,
} from './bugReproductionEvidence.service';

export type {
  EvidencePersistenceSummaryStatus,
  PersistedReproductionArtifact,
};

export type BugReproductionOutcome =
  | 'completed'
  | 'assertion_failed'
  | 'execution_failed'
  | 'timed_out'
  | 'blocked';

export interface BugReproductionRunSummary {
  runId: string;
  bugId: string;
  projectId: string;
  status: AutomationRunResult['status'];
  outcome: BugReproductionOutcome;
  evidencePersistenceStatus: EvidencePersistenceSummaryStatus;
  advisoryNotice: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  stepsTotal: number;
  stepsCompleted: number;
  stepResults: Array<Omit<AutomationStepResult, 'screenshotStorageKey'>>;
  failedStep: Omit<AutomationStepResult, 'screenshotStorageKey'> | null;
  diagnostics: AutomationDiagnosticEvent[];
  artifacts: PersistedReproductionArtifact[];
  failureSummary: string | null;
}

/**
 * In-memory per-user and global concurrency limiter guarding headless Chromium
 * process launches against concurrent resource exhaustion.
 */
export class AutomationConcurrencyGate {
  private readonly maxConcurrentGlobal: number;
  private readonly maxConcurrentPerUser: number;
  private activeGlobal = 0;
  private readonly activeByUser = new Map<string, number>();

  constructor(options?: { maxGlobal?: number; maxPerUser?: number }) {
    this.maxConcurrentGlobal = options?.maxGlobal ?? 2;
    this.maxConcurrentPerUser = options?.maxPerUser ?? 1;
  }

  public tryAcquire(userId: string): () => void {
    const userCount = this.activeByUser.get(userId) ?? 0;
    if (userCount >= this.maxConcurrentPerUser) {
      throw new AppError(
        'You already have an automated reproduction run in progress. Please wait for it to finish.',
        429
      );
    }

    if (this.activeGlobal >= this.maxConcurrentGlobal) {
      throw new AppError(
        'Automated reproduction runner is at capacity. Please try again shortly.',
        429
      );
    }

    this.activeGlobal += 1;
    this.activeByUser.set(userId, userCount + 1);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeGlobal = Math.max(0, this.activeGlobal - 1);
      const current = this.activeByUser.get(userId) ?? 1;
      if (current <= 1) {
        this.activeByUser.delete(userId);
      } else {
        this.activeByUser.set(userId, current - 1);
      }
    };
  }

  public getActiveCounts(): { global: number; users: number } {
    return {
      global: this.activeGlobal,
      users: this.activeByUser.size,
    };
  }
}

export const sharedAutomationConcurrencyGate = new AutomationConcurrencyGate();

const deriveOutcome = (result: AutomationRunResult): BugReproductionOutcome => {
  if (result.status === 'passed') return 'completed';
  if (result.status === 'timed_out') return 'timed_out';
  if (result.status === 'blocked') return 'blocked';

  const failedStep = result.stepResults.find((s) => s.status === 'failed');
  if (
    failedStep &&
    (failedStep.action === 'assert_visible' || failedStep.action === 'assert_text')
  ) {
    return 'assertion_failed';
  }
  return 'execution_failed';
};

/**
 * Validates target URL security, prepends initial navigation when needed, enforces
 * concurrency bounds, runs the Playwright reproduction engine synchronously within
 * bounded timeouts, and sanitizes diagnostics/artifacts without mutating PostgreSQL.
 */
const emitReproductionExecutedActivity = async (params: {
  bugId: string;
  workspaceId: string;
  projectId: string;
  userId: string;
  runId: string;
  outcome: BugReproductionOutcome;
  status: AutomationRunResult['status'];
  stepsTotal: number;
  stepsCompleted: number;
  durationMs: number;
  evidencePersistenceStatus: EvidencePersistenceSummaryStatus;
}): Promise<void> => {
  if (!isDatabaseConfigured()) return;
  const pool = getDbPool();
  if (!pool) return;

  try {
    await recordBugActivity(pool, {
      workspaceId: params.workspaceId,
      projectId: params.projectId,
      bugReportId: params.bugId,
      actorId: params.userId,
      eventType: 'reproduction_executed',
      newValue: {
        runId: params.runId,
        outcome: params.outcome,
        status: params.status,
        stepsTotal: params.stepsTotal,
        stepsCompleted: params.stepsCompleted,
        durationMs: params.durationMs,
        evidencePersistenceStatus: params.evidencePersistenceStatus,
      },
      metadata: {
        outcome: params.outcome,
        status: params.status,
      },
    });
  } catch {
    // Non-blocking audit telemetry: never mask reproduction run responses or security rejections
  }
};

export const executeBugReproductionRun = async (
  params: {
    bugId: string;
    projectId: string;
    workspaceId: string;
    userId: string;
    input: BugReproductionRunInput;
    signal?: AbortSignal;
  },
  deps?: {
    getConfig?: () => AutomationEngineConfig;
    evidenceProvider?: AutomationEvidenceProvider;
    storageProvider?: AttachmentStorageProvider;
    attachmentPersister?: BugAttachmentPersister;
    concurrencyGate?: AutomationConcurrencyGate;
  }
): Promise<BugReproductionRunSummary> => {
  const { bugId, projectId, workspaceId, userId, input, signal } = params;
  if (!bugId || !projectId || !workspaceId || !userId) {
    throw new AppError('Authorized bug and user context required.', 401);
  }

  const config = (deps?.getConfig ?? getProductionAutomationConfig)();

  // Pre-flight URL & allowlist validation before reserving browser resources
  const parsedTarget = await validateAutomationTargetUrl(
    input.targetUrl,
    config.security
  );

  for (const step of input.steps) {
    if (step.action === 'navigate') {
      const stepUrl = await validateAutomationTargetUrl(step.url, config.security);
      if (stepUrl.host.toLowerCase() !== parsedTarget.host.toLowerCase()) {
        throw new AutomationSecurityError(
          'Navigation steps within a reproduction run must match the approved target host.'
        );
      }
    }
  }

  const normalizedSteps: AutomationStepInput[] = [];
  const rawSteps = input.steps as AutomationStepInput[];

  if (rawSteps[0]?.action === 'navigate') {
    normalizedSteps.push(...rawSteps);
  } else {
    normalizedSteps.push(
      {
        stepOrder: 1,
        action: 'navigate',
        url: input.targetUrl,
        instruction: 'Navigate to approved bug reproduction target URL.',
      },
      ...rawSteps.map((step, index) => ({
        ...step,
        stepOrder: step.stepOrder ?? index + 2,
      }))
    );
  }

  if (normalizedSteps.length > config.maxSteps) {
    throw new AutomationValidationError(
      `Total reproduction steps (${normalizedSteps.length}) exceed maximum allowed (${config.maxSteps}).`
    );
  }

  const clampedStepTimeout = Math.min(
    input.options?.perStepTimeoutMs ?? config.defaultPerStepTimeoutMs,
    config.defaultPerStepTimeoutMs
  );
  const clampedTotalTimeout = Math.min(
    input.options?.maxExecutionMs ?? config.defaultMaxExecutionMs,
    config.defaultMaxExecutionMs
  );

  const gate = deps?.concurrencyGate ?? sharedAutomationConcurrencyGate;
  const releaseSlot = gate.tryAcquire(userId);
  const runId = crypto.randomUUID();
  const recordingProvider = deps?.evidenceProvider
    ? deps.evidenceProvider instanceof RecordingAutomationEvidenceProvider
      ? deps.evidenceProvider
      : null
    : new RecordingAutomationEvidenceProvider(config.evidenceRootDir);
  const activeEvidenceProvider =
    deps?.evidenceProvider ?? (recordingProvider as AutomationEvidenceProvider);

  try {
    const engine = new AutomatedBugReproductionEngine(
      config,
      activeEvidenceProvider
    );

    const runResult = await engine.execute(
      {
        runId,
        steps: normalizedSteps,
        options: {
          perStepTimeoutMs: clampedStepTimeout,
          maxExecutionMs: clampedTotalTimeout,
          captureScreenshotPerStep: input.options?.captureScreenshotPerStep,
          captureScreenshotOnFailure: input.options?.captureScreenshotOnFailure,
          captureFinalScreenshot: input.options?.captureFinalScreenshot,
          captureTrace: input.options?.captureTrace,
        },
      },
      { signal }
    );

    if (runResult.status === 'blocked') {
      await emitReproductionExecutedActivity({
        bugId,
        workspaceId,
        projectId,
        userId,
        runId: runResult.runId,
        outcome: 'blocked',
        status: 'blocked',
        stepsTotal: runResult.stepsTotal,
        stepsCompleted: runResult.stepsCompleted,
        durationMs: runResult.durationMs,
        evidencePersistenceStatus: 'skipped',
      });
      throw new AutomationSecurityError(
        runResult.failureSummary ||
          'Automated reproduction blocked due to security policy violation.'
      );
    }

    if (signal?.aborted) {
      throw new AppError(
        'Automated reproduction was cancelled before evidence persistence.',
        499
      );
    }

    const sanitizedSteps = runResult.stepResults.map(
      ({ screenshotStorageKey: _omittedKey, ...rest }) => rest
    );
    const failedStep =
      sanitizedSteps.find((s) => s.status === 'failed' || s.status === 'blocked') ??
      null;

    const outcome = deriveOutcome(runResult);
    const advisoryNotice =
      outcome === 'completed'
        ? 'Automated steps completed without runtime failure; developer review is still required before confirming defect behavior.'
        : 'Automated run did not complete all assertions cleanly; inspect step results and sanitized diagnostics below.';

    const sanitizedSummaryPayload = {
      runId: runResult.runId,
      bugId,
      projectId,
      status: runResult.status,
      outcome,
      advisoryNotice,
      startedAt: runResult.startedAt,
      finishedAt: runResult.finishedAt,
      durationMs: runResult.durationMs,
      stepsTotal: runResult.stepsTotal,
      stepsCompleted: runResult.stepsCompleted,
      stepResults: sanitizedSteps,
      failedStep,
      diagnostics: runResult.diagnostics,
      failureSummary: runResult.failureSummary ?? null,
    };

    const storageProvider = deps?.storageProvider ?? defaultAttachmentStorage;
    const persistenceResult = recordingProvider
      ? await persistReproductionEvidence({
          runId: runResult.runId,
          bugId,
          workspaceId,
          projectId,
          uploaderUserId: userId,
          recordedArtifacts: recordingProvider.getRecordedArtifacts(),
          sanitizedSummaryPayload,
          storageProvider,
          attachmentPersister: deps?.attachmentPersister,
        })
      : {
          artifacts: [] as PersistedReproductionArtifact[],
          persistenceStatus: 'skipped' as EvidencePersistenceSummaryStatus,
        };

    await emitReproductionExecutedActivity({
      bugId,
      workspaceId,
      projectId,
      userId,
      runId: runResult.runId,
      outcome,
      status: runResult.status,
      stepsTotal: runResult.stepsTotal,
      stepsCompleted: runResult.stepsCompleted,
      durationMs: runResult.durationMs,
      evidencePersistenceStatus: persistenceResult.persistenceStatus,
    });

    return {
      ...sanitizedSummaryPayload,
      evidencePersistenceStatus: persistenceResult.persistenceStatus,
      artifacts: persistenceResult.artifacts,
    };
  } catch (err) {
    if (err instanceof AutomationError || err instanceof AppError) {
      throw err;
    }
    throw new AppError('Automated bug reproduction failed unexpectedly.', 500);
  } finally {
    if (recordingProvider) {
      await recordingProvider.cleanupRun(runId).catch(() => undefined);
    }
    releaseSlot();
  }
};
