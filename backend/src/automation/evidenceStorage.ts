import crypto from 'crypto';
import fsPromises from 'fs/promises';
import path from 'path';
import { AutomationSecurityError } from './errors';
import { AutomationEvidenceArtifact } from './types';

export interface SaveEvidenceArtifactInput {
  runId: string;
  artifactType: AutomationEvidenceArtifact['artifactType'];
  fileName: string;
  contentType: string;
  buffer: Buffer;
  label?: string;
  stepOrder?: number;
}

/**
 * Abstraction decoupled from database/Express persistence so temporary local
 * runs can later plug into LocalAttachmentStorageProvider cleanly in Phase 8+.
 */
export interface AutomationEvidenceProvider {
  saveArtifact(input: SaveEvidenceArtifactInput): Promise<AutomationEvidenceArtifact>;
  resolveArtifactAbsolutePath(storageKey: string): string;
  cleanupRun(runId: string): Promise<void>;
}

const sanitizeRunSegment = (raw: string): string => {
  const cleaned = (raw || 'run').replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 ? cleaned.slice(0, 100) : 'run';
};

/**
 * Ephemeral filesystem evidence provider scoped strictly inside an isolated temporary root.
 *
 * Future Phase 8 integration note: a PersistentBugEvidenceProvider can implement
 * AutomationEvidenceProvider and delegate screenshot/log buffers directly to
 * LocalAttachmentStorageProvider.save({ workspaceId, projectId, bugId, extension, buffer }).
 */
export class TemporaryAutomationEvidenceProvider implements AutomationEvidenceProvider {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  public resolveArtifactAbsolutePath(storageKey: string): string {
    const cleaned = storageKey.replace(/^[/\\]+/, '');
    const resolved = path.resolve(this.rootDir, cleaned);
    const rootPrefix = this.rootDir.endsWith(path.sep)
      ? this.rootDir
      : `${this.rootDir}${path.sep}`;

    if (!resolved.startsWith(rootPrefix)) {
      throw new AutomationSecurityError('Invalid evidence artifact storage key.');
    }
    return resolved;
  }

  public async saveArtifact(
    input: SaveEvidenceArtifactInput
  ): Promise<AutomationEvidenceArtifact> {
    const safeRunId = sanitizeRunSegment(input.runId);
    const safeFileName = sanitizeRunSegment(path.basename(input.fileName));
    const uniqueFile = `${crypto.randomUUID().slice(0, 8)}-${safeFileName}`;
    const storageKey = [safeRunId, uniqueFile].join('/');

    const targetPath = this.resolveArtifactAbsolutePath(storageKey);
    await fsPromises.mkdir(path.dirname(targetPath), { recursive: true });
    await fsPromises.writeFile(targetPath, input.buffer, { mode: 0o644 });

    return {
      artifactType: input.artifactType,
      storageKey,
      contentType: input.contentType,
      sizeBytes: input.buffer.length,
      label: input.label,
      stepOrder: input.stepOrder,
    };
  }

  public async cleanupRun(runId: string): Promise<void> {
    const safeRunId = sanitizeRunSegment(runId);
    const runDir = this.resolveArtifactAbsolutePath(safeRunId);
    await fsPromises.rm(runDir, { recursive: true, force: true });
  }
}
