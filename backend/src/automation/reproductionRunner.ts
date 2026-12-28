import crypto from 'crypto';
import { Page } from 'playwright-core';
import { createIsolatedBrowserSession, IsolatedBrowserSession } from './browserLifecycle';
import {
  AutomationBrowserError,
  AutomationSecurityError,
  AutomationStepExecutionError,
  AutomationTimeoutError,
} from './errors';
import {
  AutomationEvidenceProvider,
  TemporaryAutomationEvidenceProvider,
} from './evidenceStorage';
import {
  redactSensitiveDiagnosticsText,
  validateAutomationTargetUrl,
} from './security';
import { validateAutomationRunInput } from './stepValidator';
import {
  AutomationEngineConfig,
  AutomationEvidenceArtifact,
  AutomationRunInput,
  AutomationRunResult,
  AutomationStepInput,
  AutomationStepResult,
} from './types';

const SENSITIVE_FIELD_RE = /password|passwd|secret|token|api[-_]?key/i;

const collectSensitiveValues = (steps: AutomationStepInput[]): string[] => {
  const values: string[] = [];
  for (const step of steps) {
    if (step.action === 'fill') {
      if (step.sensitive === true || SENSITIVE_FIELD_RE.test(step.selector)) {
        if (step.value.trim().length > 0) {
          values.push(step.value);
        }
      }
    }
  }
  return values;
};

const withDeadline = async <T>(
  work: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  signal?: AbortSignal
): Promise<T> => {
  if (signal?.aborted) {
    throw new AutomationBrowserError('Reproduction run cancelled due to client disconnect.');
  }
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new AutomationTimeoutError(timeoutMessage));
        }, timeoutMs);
        if (signal) {
          onAbort = () => {
            reject(
              new AutomationBrowserError(
                'Reproduction run cancelled due to client disconnect.'
              )
            );
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
};

const executeSingleStepAction = async (
  page: Page,
  step: AutomationStepInput,
  config: AutomationEngineConfig,
  stepTimeoutMs: number
): Promise<Buffer | null> => {
  page.setDefaultTimeout(stepTimeoutMs);
  page.setDefaultNavigationTimeout(stepTimeoutMs);

  switch (step.action) {
    case 'navigate': {
      await validateAutomationTargetUrl(step.url, config.security);
      await page.goto(step.url, {
        waitUntil: 'domcontentloaded',
        timeout: stepTimeoutMs,
      });
      await validateAutomationTargetUrl(page.url(), config.security);
      return null;
    }

    case 'click': {
      const locator = page.locator(step.selector).first();
      await locator.waitFor({ state: 'visible', timeout: stepTimeoutMs });
      await locator.click({ timeout: stepTimeoutMs });
      return null;
    }

    case 'fill': {
      const locator = page.locator(step.selector).first();
      await locator.waitFor({ state: 'visible', timeout: stepTimeoutMs });
      await locator.fill(step.value, { timeout: stepTimeoutMs });
      return null;
    }

    case 'select_option': {
      const locator = page.locator(step.selector).first();
      await locator.waitFor({ state: 'visible', timeout: stepTimeoutMs });
      await locator.selectOption(step.value, { timeout: stepTimeoutMs });
      return null;
    }

    case 'press_key': {
      if (step.selector) {
        const locator = page.locator(step.selector).first();
        await locator.waitFor({ state: 'visible', timeout: stepTimeoutMs });
        await locator.press(step.key, { timeout: stepTimeoutMs });
      } else {
        await page.keyboard.press(step.key);
      }
      return null;
    }

    case 'wait_for_visible': {
      const locator = page.locator(step.selector).first();
      await locator.waitFor({ state: 'visible', timeout: stepTimeoutMs });
      return null;
    }

    case 'capture_screenshot': {
      return await page.screenshot({ type: 'png', timeout: stepTimeoutMs });
    }

    case 'assert_visible': {
      const locator = page.locator(step.selector).first();
      await locator.waitFor({ state: 'visible', timeout: stepTimeoutMs });
      const visible = await locator.isVisible();
      if (!visible) {
        throw new AutomationStepExecutionError(
          `Expected element '${step.selector}' to be visible.`
        );
      }
      return null;
    }

    case 'assert_text': {
      const locator = page.locator(step.selector).first();
      await locator.waitFor({ state: 'visible', timeout: stepTimeoutMs });
      const actualText = (await locator.innerText({ timeout: stepTimeoutMs })) ?? '';
      if (!actualText.includes(step.expectedText)) {
        throw new AutomationStepExecutionError(
          `Expected text '${step.expectedText}' was not present inside '${step.selector}'.`
        );
      }
      return null;
    }
  }
};

/**
 * Reusable headless Playwright bug reproduction execution engine.
 * Validates instructions, isolates Chromium contexts per run, blocks unsafe networks,
 * redacts sensitive diagnostics, and delegates evidence artifacts cleanly.
 */
export class AutomatedBugReproductionEngine {
  private readonly config: AutomationEngineConfig;
  private readonly evidenceProvider: AutomationEvidenceProvider;

  constructor(
    config: AutomationEngineConfig,
    evidenceProvider?: AutomationEvidenceProvider
  ) {
    this.config = config;
    this.evidenceProvider =
      evidenceProvider ??
      new TemporaryAutomationEvidenceProvider(config.evidenceRootDir);
  }

  public async execute(
    rawInput: unknown,
    executionHooks?: { signal?: AbortSignal }
  ): Promise<AutomationRunResult> {
    const signal = executionHooks?.signal;
    if (signal?.aborted) {
      throw new AutomationBrowserError('Reproduction run cancelled before launch.');
    }

    const validated: AutomationRunInput = validateAutomationRunInput(
      rawInput,
      this.config.maxSteps
    );

    const runId = validated.runId ?? crypto.randomUUID();
    const perStepTimeoutMs =
      validated.options?.perStepTimeoutMs ?? this.config.defaultPerStepTimeoutMs;
    const maxExecutionMs =
      validated.options?.maxExecutionMs ?? this.config.defaultMaxExecutionMs;
    const capturePerStep =
      validated.options?.captureScreenshotPerStep ??
      this.config.captureScreenshotPerStep;
    const captureOnFailure =
      validated.options?.captureScreenshotOnFailure ??
      this.config.captureScreenshotOnFailure;
    const captureFinal =
      validated.options?.captureFinalScreenshot ?? this.config.captureFinalScreenshot;
    const captureTrace =
      validated.options?.captureTrace ?? this.config.captureTrace;

    const sensitiveValues = collectSensitiveValues(validated.steps);
    const startedAtMs = Date.now();
    const overallDeadlineMs = startedAtMs + maxExecutionMs;
    const startedAt = new Date(startedAtMs).toISOString();

    const stepResults: AutomationStepResult[] = [];
    const artifacts: AutomationEvidenceArtifact[] = [];
    let finalStatus: AutomationRunResult['status'] = 'passed';
    let failureSummary: string | undefined;

    let session: IsolatedBrowserSession | null = null;
    let onSessionAbort: (() => void) | undefined;
    try {
      session = await createIsolatedBrowserSession({
        config: this.config,
        captureTrace,
        sensitiveValues,
        signal,
      });

      if (signal) {
        onSessionAbort = () => {
          void session?.close();
        };
        signal.addEventListener('abort', onSessionAbort, { once: true });
        if (signal.aborted) {
          throw new AutomationBrowserError(
            'Reproduction run cancelled due to client disconnect.'
          );
        }
      }

      for (let idx = 0; idx < validated.steps.length; idx += 1) {
        const step = validated.steps[idx];
        const stepOrder = step.stepOrder ?? idx + 1;
        const stepStartMs = Date.now();
        const remainingMs = overallDeadlineMs - stepStartMs;

        if (remainingMs <= 0) {
          finalStatus = 'timed_out';
          failureSummary = `Total execution timeout of ${maxExecutionMs}ms exceeded before step ${stepOrder}.`;
          stepResults.push({
            stepIndex: idx,
            stepOrder,
            sourceStepId: step.sourceStepId,
            action: step.action,
            instruction: step.instruction,
            status: 'failed',
            durationMs: 0,
            errorMessage: failureSummary,
          });
          break;
        }

        const effectiveStepTimeout = Math.min(perStepTimeoutMs, remainingMs);

        try {
          const explicitShot = await withDeadline(
            executeSingleStepAction(
              session.page,
              step,
              this.config,
              effectiveStepTimeout
            ),
            effectiveStepTimeout,
            `Step ${stepOrder} (${step.action}) timed out after ${effectiveStepTimeout}ms.`,
            signal
          );

          const pendingSecurityViolation = session.getSecurityViolation();
          if (pendingSecurityViolation) {
            throw pendingSecurityViolation;
          }

          let screenshotKey: string | undefined;
          const shotBuffer =
            explicitShot ??
            (capturePerStep
              ? await session.page
                  .screenshot({ type: 'png', timeout: 2500 })
                  .catch(() => null)
              : null);

          if (shotBuffer) {
            const artifact = await this.evidenceProvider.saveArtifact({
              runId,
              artifactType: 'screenshot',
              fileName: `step-${stepOrder}-${step.action}.png`,
              contentType: 'image/png',
              buffer: shotBuffer,
              label:
                step.action === 'capture_screenshot' ? step.label : undefined,
              stepOrder,
            });
            artifacts.push(artifact);
            screenshotKey = artifact.storageKey;
          }

          stepResults.push({
            stepIndex: idx,
            stepOrder,
            sourceStepId: step.sourceStepId,
            action: step.action,
            instruction: step.instruction,
            status: 'passed',
            durationMs: Date.now() - stepStartMs,
            screenshotStorageKey: screenshotKey,
          });
        } catch (stepErr) {
          const securityViolation = session.getSecurityViolation();
          const effectiveError = securityViolation ?? stepErr;

          let failureShotKey: string | undefined;
          if (captureOnFailure) {
            const failureBuffer = await session.page
              .screenshot({ type: 'png', timeout: 2000 })
              .catch(() => null);
            if (failureBuffer) {
              const artifact = await this.evidenceProvider.saveArtifact({
                runId,
                artifactType: 'screenshot',
                fileName: `failure-step-${stepOrder}.png`,
                contentType: 'image/png',
                buffer: failureBuffer,
                label: 'failure',
                stepOrder,
              });
              artifacts.push(artifact);
              failureShotKey = artifact.storageKey;
            }
          }

          const rawErrMessage =
            effectiveError instanceof Error
              ? effectiveError.message
              : 'Step execution failed.';
          const safeErrMessage = redactSensitiveDiagnosticsText(
            rawErrMessage,
            sensitiveValues
          );

          const isSecurityErr =
            effectiveError instanceof AutomationSecurityError;
          const isTimeoutErr =
            effectiveError instanceof AutomationTimeoutError ||
            /Timeout \d+ms exceeded/i.test(rawErrMessage);

          finalStatus = isSecurityErr
            ? 'blocked'
            : isTimeoutErr
              ? 'timed_out'
              : 'failed';
          failureSummary = safeErrMessage;

          stepResults.push({
            stepIndex: idx,
            stepOrder,
            sourceStepId: step.sourceStepId,
            action: step.action,
            instruction: step.instruction,
            status: isSecurityErr ? 'blocked' : 'failed',
            durationMs: Date.now() - stepStartMs,
            errorMessage: safeErrMessage,
            screenshotStorageKey: failureShotKey,
          });
          break;
        }
      }

      if (finalStatus === 'passed' && captureFinal) {
        const finalShot = await session.page
          .screenshot({ type: 'png', timeout: 2500 })
          .catch(() => null);
        if (finalShot) {
          artifacts.push(
            await this.evidenceProvider.saveArtifact({
              runId,
              artifactType: 'screenshot',
              fileName: 'final-page.png',
              contentType: 'image/png',
              buffer: finalShot,
              label: 'final',
            })
          );
        }
      }

      const traceBuffer = await session.stopTraceIfEnabled();
      if (traceBuffer) {
        artifacts.push(
          await this.evidenceProvider.saveArtifact({
            runId,
            artifactType: 'trace',
            fileName: 'playwright-trace.zip',
            contentType: 'application/zip',
            buffer: traceBuffer,
            label: 'trace',
          })
        );
      }

      const finishedAtMs = Date.now();
      const finishedAt = new Date(finishedAtMs).toISOString();

      const diagnosticsArtifact = await this.evidenceProvider.saveArtifact({
        runId,
        artifactType: 'diagnostics',
        fileName: 'browser-diagnostics.json',
        contentType: 'application/json',
        buffer: Buffer.from(JSON.stringify(session.diagnostics, null, 2), 'utf8'),
      });
      artifacts.push(diagnosticsArtifact);

      const resultWithoutLog: AutomationRunResult = {
        runId,
        status: finalStatus,
        startedAt,
        finishedAt,
        durationMs: finishedAtMs - startedAtMs,
        stepsTotal: validated.steps.length,
        stepsCompleted: stepResults.filter((s) => s.status === 'passed').length,
        stepResults,
        diagnostics: session.diagnostics,
        artifacts,
        failureSummary,
      };

      const logArtifact = await this.evidenceProvider.saveArtifact({
        runId,
        artifactType: 'execution_log',
        fileName: 'execution-log.json',
        contentType: 'application/json',
        buffer: Buffer.from(JSON.stringify(resultWithoutLog, null, 2), 'utf8'),
      });
      artifacts.push(logArtifact);

      return resultWithoutLog;
    } finally {
      if (signal && onSessionAbort) {
        signal.removeEventListener('abort', onSessionAbort);
      }
      if (session) {
        await session.close();
      }
    }
  }
}
