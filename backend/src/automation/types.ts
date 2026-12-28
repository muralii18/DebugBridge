export const AUTOMATION_ACTIONS = [
  'navigate',
  'click',
  'fill',
  'select_option',
  'press_key',
  'wait_for_visible',
  'capture_screenshot',
  'assert_visible',
  'assert_text',
] as const;

export type AutomationActionType = (typeof AUTOMATION_ACTIONS)[number];

export interface BaseAutomationStep {
  stepOrder?: number;
  sourceStepId?: string;
  instruction?: string;
  expectedResult?: string;
  actualResult?: string;
}

export interface NavigateStep extends BaseAutomationStep {
  action: 'navigate';
  url: string;
}

export interface ClickStep extends BaseAutomationStep {
  action: 'click';
  selector: string;
}

export interface FillStep extends BaseAutomationStep {
  action: 'fill';
  selector: string;
  value: string;
  sensitive?: boolean;
}

export interface SelectOptionStep extends BaseAutomationStep {
  action: 'select_option';
  selector: string;
  value: string;
}

export interface PressKeyStep extends BaseAutomationStep {
  action: 'press_key';
  key: string;
  selector?: string;
}

export interface WaitForVisibleStep extends BaseAutomationStep {
  action: 'wait_for_visible';
  selector: string;
}

export interface CaptureScreenshotStep extends BaseAutomationStep {
  action: 'capture_screenshot';
  label?: string;
}

export interface AssertVisibleStep extends BaseAutomationStep {
  action: 'assert_visible';
  selector: string;
}

export interface AssertTextStep extends BaseAutomationStep {
  action: 'assert_text';
  selector: string;
  expectedText: string;
}

export type AutomationStepInput =
  | NavigateStep
  | ClickStep
  | FillStep
  | SelectOptionStep
  | PressKeyStep
  | WaitForVisibleStep
  | CaptureScreenshotStep
  | AssertVisibleStep
  | AssertTextStep;

export interface AutomationExecutionOptions {
  perStepTimeoutMs?: number;
  maxExecutionMs?: number;
  captureScreenshotPerStep?: boolean;
  captureScreenshotOnFailure?: boolean;
  captureFinalScreenshot?: boolean;
  captureTrace?: boolean;
}

export interface AutomationRunInput {
  runId?: string;
  steps: AutomationStepInput[];
  options?: AutomationExecutionOptions;
}

export interface AutomationSecurityPolicy {
  allowedHosts: string[];
  allowLoopbackTestHost: boolean;
}

export interface AutomationEngineConfig {
  headless: boolean;
  chromiumExecutablePath?: string;
  maxSteps: number;
  defaultPerStepTimeoutMs: number;
  defaultMaxExecutionMs: number;
  evidenceRootDir: string;
  captureScreenshotPerStep: boolean;
  captureScreenshotOnFailure: boolean;
  captureFinalScreenshot: boolean;
  captureTrace: boolean;
  security: AutomationSecurityPolicy;
}

export type AutomationDiagnosticType =
  | 'page_error'
  | 'console_error'
  | 'request_failed'
  | 'http_error'
  | 'security_blocked';

export interface AutomationDiagnosticEvent {
  type: AutomationDiagnosticType;
  timestamp: string;
  message: string;
  url?: string;
  method?: string;
  statusCode?: number;
  resourceType?: string;
}

export interface AutomationEvidenceArtifact {
  artifactType: 'screenshot' | 'execution_log' | 'diagnostics' | 'trace';
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  label?: string;
  stepOrder?: number;
}

export interface AutomationStepResult {
  stepIndex: number;
  stepOrder: number;
  sourceStepId?: string;
  action: AutomationActionType;
  instruction?: string;
  status: 'passed' | 'failed' | 'blocked';
  durationMs: number;
  errorMessage?: string;
  screenshotStorageKey?: string;
}

export interface AutomationRunResult {
  runId: string;
  status: 'passed' | 'failed' | 'timed_out' | 'blocked';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  stepsTotal: number;
  stepsCompleted: number;
  stepResults: AutomationStepResult[];
  diagnostics: AutomationDiagnosticEvent[];
  artifacts: AutomationEvidenceArtifact[];
  failureSummary?: string;
}
