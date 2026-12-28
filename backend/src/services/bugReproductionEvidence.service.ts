import path from 'path';
import {
  AutomationEvidenceArtifact,
  AutomationEvidenceProvider,
  SaveEvidenceArtifactInput,
  TemporaryAutomationEvidenceProvider,
} from '../automation';
import {
  AttachmentStorageProvider,
  defaultAttachmentStorage,
} from '../storage/attachmentStorage';
import { AppError } from '../utils/AppError';
import { BugAttachmentItem, uploadBugAttachment } from './bugCollaboration.service';

export interface RecordedEvidenceItem {
  artifactType: AutomationEvidenceArtifact['artifactType'];
  fileName: string;
  contentType: string;
  buffer: Buffer;
  label?: string;
  stepOrder?: number;
}

export type PersistedArtifactStatus = 'persisted' | 'failed' | 'ephemeral_only';

export type EvidencePersistenceSummaryStatus =
  | 'persisted'
  | 'partial_failure'
  | 'failed'
  | 'skipped';

export interface PersistedReproductionArtifact {
  attachmentId: string | null;
  artifactType: AutomationEvidenceArtifact['artifactType'];
  fileName: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string | null;
  label?: string;
  stepOrder?: number;
  storageStatus: PersistedArtifactStatus;
  downloadPath: string | null;
  error?: string;
}

/**
 * Wraps TemporaryAutomationEvidenceProvider during Playwright execution and records
 * raw artifact buffers in memory so finalized runs can persist valid artifacts cleanly
 * into PostgreSQL bug_attachments and AttachmentStorageProvider without leaks.
 */
export class RecordingAutomationEvidenceProvider implements AutomationEvidenceProvider {
  private readonly tempProvider: TemporaryAutomationEvidenceProvider;
  private readonly recorded: RecordedEvidenceItem[] = [];

  constructor(tempRootDir: string) {
    this.tempProvider = new TemporaryAutomationEvidenceProvider(tempRootDir);
  }

  public async saveArtifact(
    input: SaveEvidenceArtifactInput
  ): Promise<AutomationEvidenceArtifact> {
    const artifact = await this.tempProvider.saveArtifact(input);
    this.recorded.push({
      artifactType: input.artifactType,
      fileName: path.basename(input.fileName),
      contentType: input.contentType,
      buffer: Buffer.from(input.buffer),
      label: input.label,
      stepOrder: input.stepOrder,
    });
    return artifact;
  }

  public resolveArtifactAbsolutePath(storageKey: string): string {
    return this.tempProvider.resolveArtifactAbsolutePath(storageKey);
  }

  public async cleanupRun(runId: string): Promise<void> {
    await this.tempProvider.cleanupRun(runId);
  }

  public getRecordedArtifacts(): RecordedEvidenceItem[] {
    return [...this.recorded];
  }
}

export type BugAttachmentPersister = (
  bugId: string,
  workspaceId: string,
  projectId: string,
  uploaderUserId: string,
  file: { buffer: Buffer; originalname: string; mimetype: string },
  storageProvider: AttachmentStorageProvider
) => Promise<BugAttachmentItem>;

const toSafeArtifactErrorMessage = (error: unknown): string => {
  if (error instanceof AppError) {
    return error.message;
  }
  return 'Failed to persist evidence artifact safely.';
};

const formatPersistedFileName = (
  runId: string,
  item: RecordedEvidenceItem
): string => {
  const shortRun = runId.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 8) || 'run';
  if (item.artifactType === 'diagnostics') {
    return `repro-${shortRun}-diagnostics.json`;
  }
  if (item.artifactType === 'execution_log') {
    return `repro-${shortRun}-summary.json`;
  }
  if (item.artifactType === 'screenshot') {
    const labelPart = item.label
      ? item.label.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 30)
      : item.stepOrder !== undefined
        ? `step-${item.stepOrder}`
        : 'capture';
    return `repro-${shortRun}-${labelPart}.png`;
  }
  return item.fileName;
};

/**
 * Persists captured Playwright evidence artifacts (screenshots, sanitized diagnostics JSON,
 * and structured execution summary JSON) into existing bug_attachments storage.
 */
export const persistReproductionEvidence = async (params: {
  runId: string;
  bugId: string;
  workspaceId: string;
  projectId: string;
  uploaderUserId: string;
  recordedArtifacts: RecordedEvidenceItem[];
  sanitizedSummaryPayload: Record<string, unknown>;
  storageProvider?: AttachmentStorageProvider;
  attachmentPersister?: BugAttachmentPersister;
}): Promise<{
  artifacts: PersistedReproductionArtifact[];
  persistenceStatus: EvidencePersistenceSummaryStatus;
}> => {
  const {
    runId,
    bugId,
    workspaceId,
    projectId,
    uploaderUserId,
    recordedArtifacts,
    sanitizedSummaryPayload,
    storageProvider = defaultAttachmentStorage,
    attachmentPersister = uploadBugAttachment,
  } = params;

  if (recordedArtifacts.length === 0) {
    return {
      artifacts: [],
      persistenceStatus: 'skipped',
    };
  }

  const results: PersistedReproductionArtifact[] = [];
  let persistableCount = 0;
  let persistedCount = 0;
  let failedCount = 0;

  for (const item of recordedArtifacts) {
    const fileName = formatPersistedFileName(runId, item);

    // Trace .zip archives remain ephemeral only unless ZIP storage is safely supported
    if (item.artifactType === 'trace') {
      results.push({
        attachmentId: null,
        artifactType: 'trace',
        fileName,
        contentType: item.contentType,
        sizeBytes: item.buffer.length,
        checksumSha256: null,
        label: item.label,
        stepOrder: item.stepOrder,
        storageStatus: 'ephemeral_only',
        downloadPath: null,
      });
      continue;
    }

    persistableCount += 1;

    const bufferToPersist =
      item.artifactType === 'execution_log'
        ? Buffer.from(JSON.stringify(sanitizedSummaryPayload, null, 2), 'utf8')
        : item.buffer;

    try {
      const saved = await attachmentPersister(
        bugId,
        workspaceId,
        projectId,
        uploaderUserId,
        {
          buffer: bufferToPersist,
          originalname: fileName,
          mimetype: item.contentType,
        },
        storageProvider
      );

      persistedCount += 1;
      results.push({
        attachmentId: saved.id,
        artifactType: item.artifactType,
        fileName: saved.fileName,
        contentType: saved.mimeType,
        sizeBytes: saved.fileSizeBytes,
        checksumSha256: saved.checksumSha256,
        label: item.label,
        stepOrder: item.stepOrder,
        storageStatus: 'persisted',
        downloadPath: `/api/bugs/${bugId}/attachments/${saved.id}`,
      });
    } catch (error) {
      failedCount += 1;
      results.push({
        attachmentId: null,
        artifactType: item.artifactType,
        fileName,
        contentType: item.contentType,
        sizeBytes: bufferToPersist.length,
        checksumSha256: null,
        label: item.label,
        stepOrder: item.stepOrder,
        storageStatus: 'failed',
        downloadPath: null,
        error: toSafeArtifactErrorMessage(error),
      });
    }
  }

  let persistenceStatus: EvidencePersistenceSummaryStatus = 'skipped';
  if (persistableCount > 0) {
    if (failedCount === 0) {
      persistenceStatus = 'persisted';
    } else if (persistedCount > 0) {
      persistenceStatus = 'partial_failure';
    } else {
      persistenceStatus = 'failed';
    }
  }

  return {
    artifacts: results,
    persistenceStatus,
  };
};
