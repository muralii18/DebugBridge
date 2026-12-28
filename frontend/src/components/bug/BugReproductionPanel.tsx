import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Loader2,
  Play,
  Plus,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { ApiError, runBugReproductionRequest } from '../../services/api';
import {
  AUTOMATION_ACTION_TYPES,
  AutomationActionType,
  BugReproductionRunSummary,
} from '../../types/bug';
import { ProjectRole } from '../../types/project';
import {
  ACTION_METADATA,
  DEFAULT_OPTIONS_DRAFT,
  ReproductionOptionsDraft,
  ReproductionStepDraft,
  createStepDraft,
  validateAndBuildReproductionPayload,
} from '../../utils/bugReproduction';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { GlassCard } from '../ui/GlassCard';
import { Input } from '../ui/Input';
import { BugReproductionResultPanel } from './BugReproductionResultPanel';

interface BugReproductionPanelProps {
  bugId: string;
  workspaceId: string;
  projectId: string;
  effectiveRole: ProjectRole;
  onRunCompleted?: (run: BugReproductionRunSummary) => void;
  onArtifactDeleted?: (attachmentId: string) => void;
}

export const BugReproductionPanel: React.FC<BugReproductionPanelProps> = ({
  bugId,
  workspaceId,
  projectId,
  effectiveRole,
  onRunCompleted,
  onArtifactDeleted,
}) => {
  const canWrite = effectiveRole !== 'viewer';

  const [targetUrl, setTargetUrl] = useState('');
  const [steps, setSteps] = useState<ReproductionStepDraft[]>([
    createStepDraft('assert_visible', {
      selector: 'body',
      instruction: 'Verify main page rendered cleanly',
    }),
  ]);
  const [optionsDraft, setOptionsDraft] = useState<ReproductionOptionsDraft>(
    DEFAULT_OPTIONS_DRAFT
  );
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);

  const [targetUrlError, setTargetUrlError] = useState<string | null>(null);
  const [stepErrors, setStepErrors] = useState<Record<string, string>>({});
  const [validationError, setValidationError] = useState<string | null>(null);

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<{
    message: string;
    isBlocked?: boolean;
  } | null>(null);
  const [runResult, setRunResult] = useState<BugReproductionRunSummary | null>(null);

  const inFlightRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  // Reset form errors/results cleanly if navigating between different bugs
  useEffect(() => {
    abortControllerRef.current?.abort();
    inFlightRef.current = false;
    setRunning(false);
    setRunResult(null);
    setRunError(null);
    setValidationError(null);
    setTargetUrlError(null);
    setStepErrors({});
  }, [bugId]);

  const clearStaleExecutionState = () => {
    setRunResult(null);
    setRunError(null);
    setValidationError(null);
  };

  const handleTargetUrlChange = (value: string) => {
    setTargetUrl(value);
    setTargetUrlError(null);
    clearStaleExecutionState();
  };

  const handleUpdateStep = (
    stepId: string,
    patch: Partial<ReproductionStepDraft>
  ) => {
    setSteps((prev) =>
      prev.map((step) => (step.id === stepId ? { ...step, ...patch } : step))
    );
    setStepErrors((prev) => {
      if (!prev[stepId]) return prev;
      const next = { ...prev };
      delete next[stepId];
      return next;
    });
    clearStaleExecutionState();
  };

  const handleAddStep = (action: AutomationActionType = 'click') => {
    if (steps.length >= 25) {
      setValidationError('At most 25 structured steps can be added per run.');
      return;
    }
    setSteps((prev) => [...prev, createStepDraft(action)]);
    clearStaleExecutionState();
  };

  const handleMoveStep = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      return next;
    });
    clearStaleExecutionState();
  };

  const handleRemoveStep = (stepId: string) => {
    if (steps.length <= 1) {
      setValidationError('Keep at least one structured browser action.');
      return;
    }
    setSteps((prev) => prev.filter((step) => step.id !== stepId));
    setStepErrors((prev) => {
      if (!prev[stepId]) return prev;
      const next = { ...prev };
      delete next[stepId];
      return next;
    });
    clearStaleExecutionState();
  };

  const handleCancelRequest = () => {
    if (!running || !abortControllerRef.current) return;
    abortControllerRef.current.abort();
    inFlightRef.current = false;
    setRunning(false);
    setRunError({
      message:
        'Reproduction request cancelled in the browser. Any in-progress backend step may finish shortly.',
    });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canWrite || inFlightRef.current) {
      return;
    }

    const validation = validateAndBuildReproductionPayload(
      targetUrl,
      steps,
      optionsDraft
    );

    setTargetUrlError(validation.targetUrlError ?? null);
    setStepErrors(validation.stepErrors);

    if (!validation.payload) {
      setValidationError(
        validation.formError ?? 'Please fix the highlighted reproduction inputs.'
      );
      return;
    }

    setValidationError(null);
    setRunError(null);
    setRunResult(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightRef.current = true;
    setRunning(true);

    try {
      const response = await runBugReproductionRequest(
        bugId,
        validation.payload,
        workspaceId,
        projectId,
        controller.signal
      );

      if (!mountedRef.current || controller.signal.aborted) {
        return;
      }

      setRunResult(response.run);
      onRunCompleted?.(response.run);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }

      if (error instanceof ApiError) {
        const lowerMsg = error.message.toLowerCase();
        const isSecurityBlock =
          error.statusCode === 403 &&
          (lowerMsg.includes('allowlist') ||
            lowerMsg.includes('blocked') ||
            lowerMsg.includes('host') ||
            lowerMsg.includes('protocol') ||
            lowerMsg.includes('private') ||
            lowerMsg.includes('target url') ||
            lowerMsg.includes('security'));
        setRunError({
          message:
            error.statusCode === 502 ||
            error.statusCode === 503 ||
            error.statusCode === 504
              ? 'Automated reproduction service is temporarily unavailable. Please try again later.'
              : error.message,
          isBlocked: isSecurityBlock,
        });
      } else if (error instanceof TypeError) {
        setRunError({
          message:
            'Network error while contacting the backend reproduction API. Verify connectivity and try again.',
        });
      } else {
        setRunError({
          message: 'Automated bug reproduction could not be completed. Please try again.',
        });
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightRef.current = false;
      if (mountedRef.current) {
        setRunning(false);
      }
    }
  };

  return (
    <GlassCard variant="glass" padding="lg" data-testid="bug-reproduction-panel">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Play className="h-4 w-4 text-[#8B5CF6]" />
            <h2 className="text-base font-semibold text-[#F8FAFC]">
              Automated Bug Reproduction
            </h2>
            <Badge tone="violet">Playwright Runner</Badge>
          </div>
          <p className="mt-1 text-xs text-[#A1AFC4]">
            Execute explicitly structured browser actions against an approved target URL and store
            verified screenshots and diagnostics on this bug.
          </p>
        </div>
      </div>

      {!canWrite ? (
        <div
          data-testid="reproduction-readonly-notice"
          className="mt-4 rounded-xl border border-white/[0.08] bg-[#11182A]/75 px-4 py-3 text-xs text-[#A1AFC4]"
        >
          Your project role is <strong className="text-[#F8FAFC]">{effectiveRole}</strong>. Running
          automated reproduction requires contributor, triager, or lead project permissions.
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-4 space-y-4">
          {/* Target URL */}
          <div>
            <label
              htmlFor="repro-target-url"
              className="mb-1.5 block text-xs font-medium text-[#F8FAFC]"
            >
              Target Application URL <span className="text-[#F87171]">*</span>
            </label>
            <Input
              id="repro-target-url"
              type="url"
              surface="solid"
              disabled={running}
              value={targetUrl}
              onChange={(e) => handleTargetUrlChange(e.target.value)}
              placeholder="https://staging.yourapp.com/login"
              aria-describedby="repro-target-url-help"
              aria-invalid={Boolean(targetUrlError)}
            />
            <div
              id="repro-target-url-help"
              className="mt-1.5 flex items-start gap-1.5 text-[11px] text-[#718096]"
            >
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#22D3EE]" />
              <span>
                The backend strictly enforces the server-configured host allowlist and blocks
                private, loopback, and metadata network destinations. Client validation is
                advisory only.
              </span>
            </div>
            {targetUrlError && (
              <p
                role="alert"
                data-testid="repro-target-url-error"
                className="mt-1 text-xs text-[#F87171]"
              >
                {targetUrlError}
              </p>
            )}
          </div>

          {/* Structured Browser Actions */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#F8FAFC]">
                  Structured Browser Actions ({steps.length}/25)
                </div>
                <p className="text-[11px] text-[#718096]">
                  Only the nine supported automation actions execute. Plain-text steps above are
                  kept for human readers and never auto-executed.
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={running || steps.length >= 25}
                onClick={() => handleAddStep('click')}
                data-testid="repro-add-step-btn"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Action
              </Button>
            </div>

            <div className="space-y-2.5" data-testid="repro-steps-editor">
              {steps.map((step, index) => {
                const meta = ACTION_METADATA[step.action];
                const stepError = stepErrors[step.id];

                return (
                  <div
                    key={step.id}
                    data-testid={`repro-step-row-${index}`}
                    className={`rounded-xl border p-3.5 space-y-3 transition-colors ${
                      stepError
                        ? 'border-[#F87171]/45 bg-[#151E33]/90'
                        : 'border-white/[0.10] bg-[#11182A]/85'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex h-6 min-w-[1.5rem] items-center justify-center rounded-md border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 px-1.5 font-mono text-xs font-semibold text-[#C4B5FD]">
                          #{index + 1}
                        </span>
                        <label htmlFor={`step-action-${step.id}`} className="sr-only">
                          Action type for step {index + 1}
                        </label>
                        <select
                          id={`step-action-${step.id}`}
                          aria-label={`Step ${index + 1} action type`}
                          disabled={running}
                          value={step.action}
                          onChange={(e) =>
                            handleUpdateStep(step.id, {
                              action: e.target.value as AutomationActionType,
                            })
                          }
                          className="rounded-lg border border-white/[0.12] bg-[#151E33] px-2.5 py-1.5 text-xs font-medium text-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
                        >
                          {AUTOMATION_ACTION_TYPES.map((actionKey) => (
                            <option key={actionKey} value={actionKey}>
                              {ACTION_METADATA[actionKey].label} ({actionKey})
                            </option>
                          ))}
                        </select>
                        <span className="text-[11px] text-[#718096]">
                          {meta.description}
                        </span>
                      </div>

                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="subtle"
                          size="sm"
                          disabled={running || index === 0}
                          aria-label={`Move structured step ${index + 1} up`}
                          onClick={() => handleMoveStep(index, -1)}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="subtle"
                          size="sm"
                          disabled={running || index === steps.length - 1}
                          aria-label={`Move structured step ${index + 1} down`}
                          onClick={() => handleMoveStep(index, 1)}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="subtle"
                          size="sm"
                          disabled={running || steps.length <= 1}
                          aria-label={`Remove structured step ${index + 1}`}
                          onClick={() => handleRemoveStep(step.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {meta.needsUrl && (
                        <div className="sm:col-span-2">
                          <label
                            htmlFor={`step-url-${step.id}`}
                            className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                          >
                            Navigation URL (same host) *
                          </label>
                          <Input
                            id={`step-url-${step.id}`}
                            surface="solid"
                            disabled={running}
                            value={step.url}
                            onChange={(e) =>
                              handleUpdateStep(step.id, { url: e.target.value })
                            }
                            placeholder="https://staging.yourapp.com/dashboard"
                          />
                        </div>
                      )}

                      {(meta.needsSelector || step.action === 'press_key') && (
                        <div>
                          <label
                            htmlFor={`step-selector-${step.id}`}
                            className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                          >
                            CSS Selector{' '}
                            {meta.needsSelector ? '*' : '(optional target element)'}
                          </label>
                          <Input
                            id={`step-selector-${step.id}`}
                            surface="solid"
                            disabled={running}
                            value={step.selector}
                            onChange={(e) =>
                              handleUpdateStep(step.id, { selector: e.target.value })
                            }
                            placeholder={
                              step.action === 'fill'
                                ? '#email'
                                : step.action === 'click'
                                  ? '#submit-btn'
                                  : '#status-banner'
                            }
                          />
                        </div>
                      )}

                      {meta.needsValue && (
                        <div>
                          <label
                            htmlFor={`step-value-${step.id}`}
                            className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                          >
                            {step.action === 'select_option' ? 'Option Value *' : 'Input Value *'}
                          </label>
                          <Input
                            id={`step-value-${step.id}`}
                            type={step.action === 'fill' && step.sensitive ? 'password' : 'text'}
                            surface="solid"
                            disabled={running}
                            value={step.value}
                            onChange={(e) =>
                              handleUpdateStep(step.id, { value: e.target.value })
                            }
                            placeholder={
                              step.action === 'select_option' ? 'triager' : 'qa@example.com'
                            }
                          />
                        </div>
                      )}

                      {meta.needsKey && (
                        <div>
                          <label
                            htmlFor={`step-key-${step.id}`}
                            className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                          >
                            Key Name *
                          </label>
                          <Input
                            id={`step-key-${step.id}`}
                            surface="solid"
                            disabled={running}
                            value={step.key}
                            onChange={(e) =>
                              handleUpdateStep(step.id, { key: e.target.value })
                            }
                            placeholder="Enter"
                          />
                        </div>
                      )}

                      {meta.needsExpectedText && (
                        <div>
                          <label
                            htmlFor={`step-expected-${step.id}`}
                            className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                          >
                            Expected Substring *
                          </label>
                          <Input
                            id={`step-expected-${step.id}`}
                            surface="solid"
                            disabled={running}
                            value={step.expectedText}
                            onChange={(e) =>
                              handleUpdateStep(step.id, { expectedText: e.target.value })
                            }
                            placeholder="Welcome back"
                          />
                        </div>
                      )}

                      {meta.allowsLabel && (
                        <div>
                          <label
                            htmlFor={`step-label-${step.id}`}
                            className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                          >
                            Screenshot Label (optional, alphanumeric)
                          </label>
                          <Input
                            id={`step-label-${step.id}`}
                            surface="solid"
                            disabled={running}
                            value={step.label}
                            onChange={(e) =>
                              handleUpdateStep(step.id, { label: e.target.value })
                            }
                            placeholder="after-submit"
                          />
                        </div>
                      )}

                      <div>
                        <label
                          htmlFor={`step-note-${step.id}`}
                          className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                        >
                          Step Note (optional)
                        </label>
                        <Input
                          id={`step-note-${step.id}`}
                          surface="solid"
                          disabled={running}
                          value={step.instruction}
                          onChange={(e) =>
                            handleUpdateStep(step.id, { instruction: e.target.value })
                          }
                          placeholder="Readable note for result timeline"
                        />
                      </div>
                    </div>

                    {step.action === 'fill' && (
                      <label className="inline-flex items-center gap-2 text-xs text-[#A1AFC4]">
                        <input
                          type="checkbox"
                          disabled={running}
                          checked={step.sensitive}
                          onChange={(e) =>
                            handleUpdateStep(step.id, { sensitive: e.target.checked })
                          }
                          className="rounded border-white/20 bg-[#151E33] text-[#8B5CF6] focus:ring-[#8B5CF6]"
                        />
                        Mask & redact sensitive input in diagnostics
                      </label>
                    )}

                    {stepError && (
                      <p
                        role="alert"
                        data-testid={`repro-step-error-${index}`}
                        className="text-xs text-[#F87171]"
                      >
                        {stepError}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Execution Options Disclosure */}
          <div className="rounded-xl border border-white/[0.08] bg-[#11182A]/60">
            <button
              type="button"
              disabled={running}
              onClick={() => setShowAdvancedOptions((prev) => !prev)}
              aria-expanded={showAdvancedOptions}
              className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-[#A1AFC4] hover:text-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] rounded-xl"
            >
              <span>Execution & Evidence Capture Options</span>
              {showAdvancedOptions ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>

            {showAdvancedOptions && (
              <div className="grid grid-cols-1 gap-3 border-t border-white/[0.08] px-4 py-3.5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="repro-step-timeout"
                    className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                  >
                    Per-Step Timeout ms (optional, 100–30000)
                  </label>
                  <Input
                    id="repro-step-timeout"
                    type="number"
                    min={100}
                    max={30000}
                    surface="solid"
                    disabled={running}
                    value={optionsDraft.perStepTimeoutMs}
                    onChange={(e) => {
                      setOptionsDraft((prev) => ({
                        ...prev,
                        perStepTimeoutMs: e.target.value,
                      }));
                      clearStaleExecutionState();
                    }}
                    placeholder="Default (server clamped)"
                  />
                </div>
                <div>
                  <label
                    htmlFor="repro-max-timeout"
                    className="mb-1 block text-[11px] font-medium text-[#A1AFC4]"
                  >
                    Max Run Duration ms (optional, 200–120000)
                  </label>
                  <Input
                    id="repro-max-timeout"
                    type="number"
                    min={200}
                    max={120000}
                    surface="solid"
                    disabled={running}
                    value={optionsDraft.maxExecutionMs}
                    onChange={(e) => {
                      setOptionsDraft((prev) => ({
                        ...prev,
                        maxExecutionMs: e.target.value,
                      }));
                      clearStaleExecutionState();
                    }}
                    placeholder="Default (server clamped)"
                  />
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-[#A1AFC4]">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={optionsDraft.captureScreenshotPerStep}
                    onChange={(e) => {
                      setOptionsDraft((prev) => ({
                        ...prev,
                        captureScreenshotPerStep: e.target.checked,
                      }));
                      clearStaleExecutionState();
                    }}
                    className="rounded border-white/20 bg-[#151E33] text-[#8B5CF6]"
                  />
                  Capture screenshot after every step
                </label>

                <label className="inline-flex items-center gap-2 text-xs text-[#A1AFC4]">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={optionsDraft.captureScreenshotOnFailure}
                    onChange={(e) => {
                      setOptionsDraft((prev) => ({
                        ...prev,
                        captureScreenshotOnFailure: e.target.checked,
                      }));
                      clearStaleExecutionState();
                    }}
                    className="rounded border-white/20 bg-[#151E33] text-[#8B5CF6]"
                  />
                  Capture screenshot on failure
                </label>

                <label className="inline-flex items-center gap-2 text-xs text-[#A1AFC4]">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={optionsDraft.captureFinalScreenshot}
                    onChange={(e) => {
                      setOptionsDraft((prev) => ({
                        ...prev,
                        captureFinalScreenshot: e.target.checked,
                      }));
                      clearStaleExecutionState();
                    }}
                    className="rounded border-white/20 bg-[#151E33] text-[#8B5CF6]"
                  />
                  Capture final page screenshot
                </label>

                <label className="inline-flex items-center gap-2 text-xs text-[#A1AFC4]">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={optionsDraft.captureTrace}
                    onChange={(e) => {
                      setOptionsDraft((prev) => ({
                        ...prev,
                        captureTrace: e.target.checked,
                      }));
                      clearStaleExecutionState();
                    }}
                    className="rounded border-white/20 bg-[#151E33] text-[#8B5CF6]"
                  />
                  Generate trace archive (ephemeral only)
                </label>
              </div>
            )}
          </div>

          {validationError && (
            <div
              role="alert"
              data-testid="reproduction-validation-error"
              className="flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{validationError}</span>
            </div>
          )}

          {/* Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[11px] text-[#718096]">
              Runs synchronously in an isolated headless Chromium context.
            </span>

            <div className="flex items-center gap-2">
              {running && (
                <Button
                  type="button"
                  variant="ghost"
                  size="md"
                  onClick={handleCancelRequest}
                  data-testid="repro-cancel-btn"
                >
                  <Square className="h-3.5 w-3.5" />
                  Cancel Request
                </Button>
              )}
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={running}
                data-testid="run-reproduction-btn"
              >
                {running ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Running Automated Reproduction...
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" />
                    Run Automated Reproduction
                  </>
                )}
              </Button>
            </div>
          </div>

          {running && (
            <div
              role="status"
              data-testid="reproduction-loading-banner"
              className="flex items-center gap-2.5 rounded-xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/10 px-4 py-3 text-xs text-[#C4B5FD]"
            >
              <Loader2 className="h-4 w-4 animate-spin shrink-0 text-[#22D3EE]" />
              <span>
                Executing structured Playwright steps on the backend runner. Please wait for the
                run result and evidence persistence summary...
              </span>
            </div>
          )}

          {runError && (
            <div
              role="alert"
              data-testid="reproduction-run-error"
              className="flex items-start gap-2.5 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-xs text-[#F87171]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1">
                {runError.isBlocked && (
                  <Badge tone="error" data-testid="reproduction-blocked-badge">
                    Blocked by Security Policy
                  </Badge>
                )}
                <p>{runError.message}</p>
              </div>
            </div>
          )}

          {runResult && (
            <BugReproductionResultPanel
              bugId={bugId}
              workspaceId={workspaceId}
              projectId={projectId}
              run={runResult}
              canWrite={canWrite}
              onArtifactDeleted={onArtifactDeleted}
            />
          )}
        </form>
      )}
    </GlassCard>
  );
};
