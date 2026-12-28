import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileJson,
  FileText,
  Image as ImageIcon,
  Info,
  Package,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  ApiError,
  deleteBugAttachmentRequest,
  fetchBugAttachmentBlobRequest,
} from '../../services/api';
import {
  BugReproductionOutcome,
  BugReproductionRunSummary,
  EvidencePersistenceStatus,
  PersistedReproductionArtifactItem,
} from '../../types/bug';
import { formatEvidenceBytes } from '../../utils/bugReproduction';
import { Badge, BadgeTone } from '../ui/Badge';
import { Button } from '../ui/Button';

interface BugReproductionResultPanelProps {
  bugId: string;
  workspaceId: string;
  projectId: string;
  run: BugReproductionRunSummary;
  canWrite: boolean;
  onArtifactDeleted?: (attachmentId: string) => void;
}

interface ArtifactPreviewState {
  artifact: PersistedReproductionArtifactItem;
  objectUrl: string | null;
  textContent: string | null;
}

const OUTCOME_META: Record<
  BugReproductionOutcome,
  { label: string; tone: BadgeTone; description: string }
> = {
  completed: {
    label: 'Completed',
    tone: 'success',
    description: 'All structured Playwright steps finished without runtime errors.',
  },
  assertion_failed: {
    label: 'Assertion Failed',
    tone: 'warning',
    description: 'Playwright executed until a UI assertion check did not match.',
  },
  execution_failed: {
    label: 'Execution Failed',
    tone: 'error',
    description: 'A browser interaction failed (for example, element not found or navigation error).',
  },
  timed_out: {
    label: 'Timed Out',
    tone: 'warning',
    description: 'Execution exceeded the step or overall run timeout.',
  },
  blocked: {
    label: 'Blocked',
    tone: 'error',
    description: 'Execution was blocked by backend security or URL allowlist controls.',
  },
};

const PERSISTENCE_BANNER: Record<
  EvidencePersistenceStatus,
  { label: string; classes: string; tone: BadgeTone }
> = {
  persisted: {
    label: 'Persisted to Evidence Attachments',
    classes: 'border-[#34D399]/30 bg-[#34D399]/10 text-[#34D399]',
    tone: 'success',
  },
  partial_failure: {
    label: 'Partially Persisted (Some Artifacts Failed Validation/Limits)',
    classes: 'border-[#FBBF24]/30 bg-[#FBBF24]/10 text-[#FBBF24]',
    tone: 'warning',
  },
  failed: {
    label: 'Evidence Persistence Failed (Nothing Saved)',
    classes: 'border-[#F87171]/30 bg-[#F87171]/10 text-[#F87171]',
    tone: 'error',
  },
  skipped: {
    label: 'Evidence Persistence Skipped',
    classes: 'border-white/[0.12] bg-white/[0.04] text-[#A1AFC4]',
    tone: 'neutral',
  },
};

const ARTIFACT_TYPE_LABELS: Record<PersistedReproductionArtifactItem['artifactType'], string> = {
  screenshot: 'Screenshot',
  diagnostics: 'Diagnostics JSON',
  execution_log: 'Summary JSON',
  trace: 'Playwright Trace',
};

const renderArtifactIcon = (artifact: PersistedReproductionArtifactItem) => {
  if (artifact.artifactType === 'screenshot') {
    return <ImageIcon className="h-4 w-4 text-[#22D3EE]" />;
  }
  if (artifact.artifactType === 'diagnostics' || artifact.artifactType === 'execution_log') {
    return <FileJson className="h-4 w-4 text-[#8B5CF6]" />;
  }
  if (artifact.artifactType === 'trace') {
    return <Package className="h-4 w-4 text-[#FBBF24]" />;
  }
  return <FileText className="h-4 w-4 text-[#3B82F6]" />;
};

const renderOutcomeIcon = (outcome: BugReproductionOutcome) => {
  switch (outcome) {
    case 'completed':
      return <CheckCircle2 className="h-4 w-4 text-[#34D399]" />;
    case 'assertion_failed':
      return <AlertTriangle className="h-4 w-4 text-[#FBBF24]" />;
    case 'timed_out':
      return <Clock className="h-4 w-4 text-[#FBBF24]" />;
    case 'blocked':
      return <ShieldAlert className="h-4 w-4 text-[#F87171]" />;
    case 'execution_failed':
      return <Ban className="h-4 w-4 text-[#F87171]" />;
  }
};

export const BugReproductionResultPanel: React.FC<BugReproductionResultPanelProps> = ({
  bugId,
  workspaceId,
  projectId,
  run,
  canWrite,
  onArtifactDeleted,
}) => {
  const [busyAttachmentId, setBusyAttachmentId] = useState<string | null>(null);
  const [deletedIds, setDeletedIds] = useState<Set<string>>(new Set());
  const [artifactError, setArtifactError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArtifactPreviewState | null>(null);

  useEffect(() => {
    setDeletedIds(new Set());
    setArtifactError(null);
    setPreview((prev) => {
      if (prev?.objectUrl) {
        URL.revokeObjectURL(prev.objectUrl);
      }
      return null;
    });
  }, [run.runId]);

  useEffect(() => {
    return () => {
      if (preview?.objectUrl) {
        URL.revokeObjectURL(preview.objectUrl);
      }
    };
  }, [preview]);

  const outcomeMeta = OUTCOME_META[run.outcome];
  const persistenceMeta = PERSISTENCE_BANNER[run.evidencePersistenceStatus];

  const passedCount = run.stepResults.filter((s) => s.status === 'passed').length;
  const failedCount = run.stepResults.filter(
    (s) => s.status === 'failed' || s.status === 'blocked'
  ).length;
  const timedOutCount =
    run.outcome === 'timed_out'
      ? Math.max(1, failedCount || run.stepsTotal - run.stepsCompleted)
      : 0;

  const closePreview = () => {
    if (preview?.objectUrl) {
      URL.revokeObjectURL(preview.objectUrl);
    }
    setPreview(null);
  };

  const handlePreviewArtifact = async (artifact: PersistedReproductionArtifactItem) => {
    if (!artifact.attachmentId || artifact.storageStatus !== 'persisted') return;
    setArtifactError(null);
    setBusyAttachmentId(artifact.attachmentId);
    try {
      const blob = await fetchBugAttachmentBlobRequest(
        bugId,
        artifact.attachmentId,
        true,
        workspaceId,
        projectId
      );
      if (preview?.objectUrl) {
        URL.revokeObjectURL(preview.objectUrl);
      }
      if (artifact.contentType === 'application/json') {
        const raw = await blob.text();
        let formatted = raw;
        try {
          formatted = JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
          formatted = raw;
        }
        setPreview({
          artifact,
          objectUrl: null,
          textContent: formatted.slice(0, 25000),
        });
      } else {
        const url = URL.createObjectURL(blob);
        setPreview({
          artifact,
          objectUrl: url,
          textContent: null,
        });
      }
    } catch (error) {
      setArtifactError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load persisted evidence preview.'
      );
    } finally {
      setBusyAttachmentId(null);
    }
  };

  const handleDownloadArtifact = async (artifact: PersistedReproductionArtifactItem) => {
    if (!artifact.attachmentId || artifact.storageStatus !== 'persisted') return;
    setArtifactError(null);
    setBusyAttachmentId(artifact.attachmentId);
    try {
      const blob = await fetchBugAttachmentBlobRequest(
        bugId,
        artifact.attachmentId,
        false,
        workspaceId,
        projectId
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = artifact.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setArtifactError(
        error instanceof ApiError
          ? error.message
          : 'Unable to download persisted evidence artifact.'
      );
    } finally {
      setBusyAttachmentId(null);
    }
  };

  const handleDeleteArtifact = async (artifact: PersistedReproductionArtifactItem) => {
    if (!canWrite || !artifact.attachmentId || artifact.storageStatus !== 'persisted') return;
    setArtifactError(null);
    setBusyAttachmentId(artifact.attachmentId);
    try {
      await deleteBugAttachmentRequest(bugId, artifact.attachmentId, workspaceId, projectId);
      if (preview?.artifact.attachmentId === artifact.attachmentId) {
        closePreview();
      }
      setDeletedIds((prev) => new Set(prev).add(artifact.attachmentId!));
      onArtifactDeleted?.(artifact.attachmentId);
    } catch (error) {
      setArtifactError(
        error instanceof ApiError
          ? error.message
          : 'Unable to delete persisted evidence artifact.'
      );
    } finally {
      setBusyAttachmentId(null);
    }
  };

  return (
    <div
      data-testid="bug-reproduction-result-panel"
      aria-live="polite"
      className="mt-5 space-y-4 rounded-xl border border-white/[0.12] bg-[#0B1020]/90 p-4 sm:p-5"
    >
      {/* Header & Outcome */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          {renderOutcomeIcon(run.outcome)}
          <h3 className="text-sm font-semibold text-[#F8FAFC]">
            Latest Automated Reproduction Run
          </h3>
          <Badge tone={outcomeMeta.tone} data-testid="reproduction-outcome-badge">
            {outcomeMeta.label}
          </Badge>
          <span className="font-mono text-[11px] text-[#718096]">
            Run {run.runId.slice(0, 8)}
          </span>
        </div>

        <span className="text-[11px] text-[#718096]">
          Finished {new Date(run.finishedAt).toLocaleTimeString()}
        </span>
      </div>

      <p className="text-xs text-[#A1AFC4]">{outcomeMeta.description}</p>

      {/* Metrics summary strip */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        <div className="rounded-lg border border-white/[0.08] bg-[#11182A]/85 px-3 py-2">
          <div className="text-[11px] text-[#718096]">Duration</div>
          <div className="mt-0.5 text-sm font-semibold text-[#F8FAFC]">
            {run.durationMs} ms
          </div>
        </div>
        <div className="rounded-lg border border-white/[0.08] bg-[#11182A]/85 px-3 py-2">
          <div className="text-[11px] text-[#718096]">Total Steps</div>
          <div className="mt-0.5 text-sm font-semibold text-[#F8FAFC]">
            {run.stepsTotal}
          </div>
        </div>
        <div className="rounded-lg border border-white/[0.08] bg-[#11182A]/85 px-3 py-2">
          <div className="text-[11px] text-[#718096]">Passed Steps</div>
          <div className="mt-0.5 text-sm font-semibold text-[#34D399]">
            {passedCount}
          </div>
        </div>
        <div className="rounded-lg border border-white/[0.08] bg-[#11182A]/85 px-3 py-2">
          <div className="text-[11px] text-[#718096]">Failed Steps</div>
          <div
            className={`mt-0.5 text-sm font-semibold ${
              failedCount > 0 ? 'text-[#F87171]' : 'text-[#A1AFC4]'
            }`}
          >
            {failedCount}
          </div>
        </div>
        <div className="col-span-2 rounded-lg border border-white/[0.08] bg-[#11182A]/85 px-3 py-2 sm:col-span-1">
          <div className="text-[11px] text-[#718096]">Timed-Out Steps</div>
          <div
            className={`mt-0.5 text-sm font-semibold ${
              timedOutCount > 0 ? 'text-[#FBBF24]' : 'text-[#A1AFC4]'
            }`}
          >
            {timedOutCount}
          </div>
        </div>
      </div>

      {/* Advisory Notice */}
      <div
        data-testid="reproduction-advisory-notice"
        className="flex items-start gap-2.5 rounded-lg border border-[#3B82F6]/30 bg-[#3B82F6]/10 px-3.5 py-2.5 text-xs text-[#93C5FD]"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <p>{run.advisoryNotice}</p>
          <p className="mt-0.5 text-[11px] text-[#93C5FD]/80">
            Note: Successful completion verifies that these scripted steps ran cleanly, not that
            the underlying defect is resolved or confirmed.
          </p>
        </div>
      </div>

      {/* Failed step & sanitized failure summary */}
      {(run.failedStep || run.failureSummary) && (
        <div
          role="alert"
          data-testid="reproduction-failure-details"
          className="rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-3 text-xs text-[#F87171]"
        >
          <div className="flex items-center gap-2 font-semibold">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>
              {run.failedStep
                ? `Step ${run.failedStep.stepOrder} (${run.failedStep.action}) did not complete`
                : 'Failure Details'}
            </span>
          </div>
          {run.failedStep?.instruction && (
            <p className="mt-1 text-[#FCA5A5]">{run.failedStep.instruction}</p>
          )}
          <p className="mt-1 font-mono text-[11px] text-[#FECACA]">
            {run.failedStep?.errorMessage || run.failureSummary}
          </p>
        </div>
      )}

      {/* Individual Step Results */}
      {run.stepResults.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#A1AFC4]">
            Step Execution Breakdown
          </h4>
          <ol className="space-y-2" data-testid="reproduction-step-results">
            {run.stepResults.map((step) => {
              const stepTone: BadgeTone =
                step.status === 'passed'
                  ? 'success'
                  : step.status === 'blocked'
                    ? 'error'
                    : 'error';
              return (
                <li
                  key={`${step.stepIndex}-${step.stepOrder}`}
                  className="flex flex-col gap-2 rounded-lg border border-white/[0.08] bg-[#11182A]/75 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded border border-white/[0.12] bg-white/[0.04] px-1.5 font-mono text-[11px] text-[#C4B5FD]">
                        #{step.stepOrder}
                      </span>
                      <span className="font-mono font-medium text-[#F8FAFC]">
                        {step.action}
                      </span>
                      <Badge tone={stepTone}>{step.status}</Badge>
                      <span className="text-[#718096]">{step.durationMs} ms</span>
                    </div>
                    {step.instruction && (
                      <p className="text-[#A1AFC4]">{step.instruction}</p>
                    )}
                    {step.errorMessage && (
                      <p className="font-mono text-[11px] text-[#FCA5A5]">
                        {step.errorMessage}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* Sanitized Browser Diagnostics */}
      {run.diagnostics.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#A1AFC4]">
            Sanitized Browser Diagnostics ({run.diagnostics.length})
          </h4>
          <ul className="space-y-1.5" data-testid="reproduction-diagnostics-list">
            {run.diagnostics.map((diag, idx) => (
              <li
                key={`${diag.timestamp}-${idx}`}
                className="rounded-lg border border-white/[0.08] bg-[#11182A]/75 px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={
                      diag.type === 'security_blocked' || diag.type === 'page_error'
                        ? 'error'
                        : 'warning'
                    }
                  >
                    {diag.type}
                  </Badge>
                  {diag.method && (
                    <span className="font-mono text-[#A1AFC4]">{diag.method}</span>
                  )}
                  {diag.statusCode !== undefined && (
                    <span className="font-mono text-[#FBBF24]">HTTP {diag.statusCode}</span>
                  )}
                  <span className="ml-auto text-[11px] text-[#718096]">
                    {new Date(diag.timestamp).toLocaleTimeString()}
                  </span>
                </div>
                <p className="mt-1 break-all font-mono text-[11px] text-[#E2E8F0]">
                  {diag.message}
                </p>
                {diag.url && (
                  <p className="mt-0.5 break-all font-mono text-[11px] text-[#718096]">
                    {diag.url}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Persisted Evidence Artifacts */}
      <div className="space-y-2.5 border-t border-white/[0.08] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#A1AFC4]">
            Captured Evidence & Storage Status
          </h4>
          <span
            data-testid="evidence-persistence-badge"
            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${persistenceMeta.classes}`}
          >
            {persistenceMeta.label}
          </span>
        </div>

        {artifactError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3 py-2 text-xs text-[#F87171]"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{artifactError}</span>
          </div>
        )}

        {run.artifacts.length === 0 ? (
          <p className="rounded-lg border border-white/[0.08] bg-[#11182A]/60 px-3.5 py-3 text-xs text-[#A1AFC4]">
            No evidence artifacts were generated for this run.
          </p>
        ) : (
          <div className="space-y-2" data-testid="reproduction-artifacts-list">
            {run.artifacts.map((artifact, idx) => {
              const isDeleted =
                artifact.attachmentId !== null && deletedIds.has(artifact.attachmentId);
              const isPersisted =
                artifact.storageStatus === 'persisted' &&
                artifact.attachmentId !== null &&
                !isDeleted;
              const isBusy =
                artifact.attachmentId !== null && busyAttachmentId === artifact.attachmentId;
              const canPreview =
                isPersisted &&
                (artifact.contentType.startsWith('image/') ||
                  artifact.contentType === 'application/json');

              return (
                <div
                  key={`${artifact.fileName}-${idx}`}
                  data-testid={`reproduction-artifact-row-${artifact.artifactType}`}
                  className="flex flex-col gap-2.5 rounded-lg border border-white/[0.08] bg-[#11182A]/85 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.10] bg-white/[0.04]">
                      {renderArtifactIcon(artifact)}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-xs font-medium text-[#F8FAFC]">
                          {artifact.fileName}
                        </span>
                        <Badge tone="neutral">
                          {ARTIFACT_TYPE_LABELS[artifact.artifactType]}
                        </Badge>
                        {artifact.stepOrder !== undefined && (
                          <Badge tone="violet">Step {artifact.stepOrder}</Badge>
                        )}
                        {isDeleted ? (
                          <Badge tone="neutral">Deleted</Badge>
                        ) : (
                          <Badge
                            tone={
                              artifact.storageStatus === 'persisted'
                                ? 'success'
                                : artifact.storageStatus === 'ephemeral_only'
                                  ? 'warning'
                                  : 'error'
                            }
                          >
                            {artifact.storageStatus === 'persisted'
                              ? 'Saved'
                              : artifact.storageStatus === 'ephemeral_only'
                                ? 'Ephemeral Only'
                                : 'Save Failed'}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#718096]">
                        <span>{formatEvidenceBytes(artifact.sizeBytes)}</span>
                        {artifact.label && <span>· Label: {artifact.label}</span>}
                        <span className="font-mono">{artifact.contentType}</span>
                      </div>
                      {artifact.storageStatus === 'failed' && (
                        <p className="mt-1 text-[11px] text-[#FCA5A5]">
                          {artifact.error ||
                            'This artifact was rejected or failed persistence and was not saved.'}
                        </p>
                      )}
                      {artifact.storageStatus === 'ephemeral_only' && (
                        <p className="mt-1 text-[11px] text-[#FBBF24]">
                          Trace archives are cleaned up after execution and are not stored in
                          attachments.
                        </p>
                      )}
                    </div>
                  </div>

                  {isPersisted && (
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {canPreview && (
                        <Button
                          variant="subtle"
                          size="sm"
                          disabled={isBusy}
                          aria-label={`Preview artifact ${artifact.fileName}`}
                          onClick={() => void handlePreviewArtifact(artifact)}
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Preview
                        </Button>
                      )}
                      <Button
                        variant="subtle"
                        size="sm"
                        disabled={isBusy}
                        aria-label={`Download artifact ${artifact.fileName}`}
                        onClick={() => void handleDownloadArtifact(artifact)}
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download
                      </Button>
                      {canWrite && (
                        <Button
                          variant="subtle"
                          size="sm"
                          disabled={isBusy}
                          aria-label={`Delete artifact ${artifact.fileName}`}
                          onClick={() => void handleDeleteArtifact(artifact)}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                          Delete
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {preview && (
          <div
            data-testid="reproduction-artifact-preview"
            className="mt-3 space-y-2.5 rounded-xl border border-[#22D3EE]/30 bg-[#11182A] p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#67E8F9]">
                Preview: {preview.artifact.fileName}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={closePreview}
                aria-label="Close reproduction artifact preview"
              >
                <X className="h-3.5 w-3.5" />
                Close
              </Button>
            </div>
            {preview.objectUrl && (
              <img
                src={preview.objectUrl}
                alt={preview.artifact.fileName}
                className="max-h-96 rounded-lg border border-white/[0.10] object-contain"
              />
            )}
            {preview.textContent !== null && (
              <pre className="max-h-72 overflow-auto rounded-lg border border-white/[0.10] bg-[#0B1020] p-3 font-mono text-xs text-[#E2E8F0] whitespace-pre-wrap">
                {preview.textContent}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
