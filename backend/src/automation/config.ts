import os from 'os';
import path from 'path';
import { AutomationConfigError } from './errors';
import { AutomationEngineConfig } from './types';

const parsePositiveInt = (raw: string | undefined, fallback: number): number => {
  if (!raw || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const parseAllowedHosts = (raw: string | undefined): string[] => {
  if (!raw || raw.trim() === '') {
    return [];
  }
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0 && item !== '*');
};

export const getProductionAutomationConfig = (): AutomationEngineConfig => {
  const evidenceRoot =
    process.env.AUTOMATION_EVIDENCE_DIR?.trim() ||
    path.join(os.tmpdir(), 'debugbridge-automation-evidence');

  return {
    headless: true,
    chromiumExecutablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined,
    maxSteps: parsePositiveInt(process.env.AUTOMATION_MAX_STEPS, 25),
    defaultPerStepTimeoutMs: parsePositiveInt(
      process.env.AUTOMATION_STEP_TIMEOUT_MS,
      5000
    ),
    defaultMaxExecutionMs: parsePositiveInt(
      process.env.AUTOMATION_MAX_EXECUTION_MS,
      30000
    ),
    evidenceRootDir: path.resolve(evidenceRoot),
    captureScreenshotPerStep: false,
    captureScreenshotOnFailure: true,
    captureFinalScreenshot: true,
    captureTrace: false,
    security: {
      // Production fails closed unless explicit non-private approved hosts are supplied
      allowedHosts: parseAllowedHosts(process.env.AUTOMATION_ALLOWED_HOSTS),
      allowLoopbackTestHost: false,
    },
  };
};

/**
 * Explicitly scoped test-only configuration builder for automated verification
 * against local ephemeral HTTP fixtures. Refuses to enable loopback exemptions in production.
 */
export const createTestFixtureAutomationConfig = (params: {
  allowedHosts: string[];
  evidenceRootDir?: string;
  maxSteps?: number;
  defaultPerStepTimeoutMs?: number;
  defaultMaxExecutionMs?: number;
  captureScreenshotPerStep?: boolean;
  captureScreenshotOnFailure?: boolean;
  captureFinalScreenshot?: boolean;
  captureTrace?: boolean;
}): AutomationEngineConfig => {
  if (process.env.NODE_ENV === 'production') {
    throw new AutomationConfigError(
      'Test-only loopback automation configuration cannot be enabled in production.'
    );
  }

  const normalizedHosts = params.allowedHosts
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0 && h !== '*');

  if (normalizedHosts.length === 0) {
    throw new AutomationConfigError(
      'Test automation config requires at least one explicit local fixture host.'
    );
  }

  const base = getProductionAutomationConfig();
  return {
    ...base,
    headless: true,
    maxSteps: params.maxSteps ?? base.maxSteps,
    defaultPerStepTimeoutMs:
      params.defaultPerStepTimeoutMs ?? base.defaultPerStepTimeoutMs,
    defaultMaxExecutionMs:
      params.defaultMaxExecutionMs ?? base.defaultMaxExecutionMs,
    evidenceRootDir: path.resolve(
      params.evidenceRootDir ??
        path.join(os.tmpdir(), 'debugbridge-automation-test-evidence')
    ),
    captureScreenshotPerStep: params.captureScreenshotPerStep ?? false,
    captureScreenshotOnFailure: params.captureScreenshotOnFailure ?? true,
    captureFinalScreenshot: params.captureFinalScreenshot ?? true,
    captureTrace: params.captureTrace ?? false,
    security: {
      allowedHosts: normalizedHosts,
      allowLoopbackTestHost: true,
    },
  };
};
