import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Paperclip,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  ApiError,
  deleteBugAttachmentRequest,
  fetchBugAttachmentBlobRequest,
  uploadBugAttachmentRequest,
} from '../../services/api';
import { BugAttachmentItem } from '../../types/bug';
import { ProjectRole } from '../../types/project';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { GlassCard } from '../ui/GlassCard';

interface BugEvidenceSectionProps {
  bugId: string;
  workspaceId: string;
  projectId: string;
  attachments: BugAttachmentItem[];
  currentUserId?: string;
  effectiveRole: ProjectRole;
  onAttachmentsChanged: (
    nextAttachments: BugAttachmentItem[],
    refreshActivity?: boolean
  ) => void;
}

interface PreviewState {
  attachment: BugAttachmentItem;
  objectUrl: string | null;
  textContent: string | null;
}

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const isPreviewSupported = (mimeType: string): boolean =>
  mimeType.startsWith('image/') ||
  mimeType.startsWith('video/') ||
  mimeType === 'text/plain' ||
  mimeType === 'application/json' ||
  mimeType === 'application/pdf';

const renderTypeIcon = (mimeType: string) => {
  if (mimeType.startsWith('image/')) {
    return <ImageIcon className="h-4 w-4 text-[#22D3EE]" />;
  }
  if (mimeType.startsWith('video/')) {
    return <Video className="h-4 w-4 text-[#8B5CF6]" />;
  }
  return <FileText className="h-4 w-4 text-[#3B82F6]" />;
};

export const BugEvidenceSection: React.FC<BugEvidenceSectionProps> = ({
  bugId,
  workspaceId,
  projectId,
  attachments,
  currentUserId,
  effectiveRole,
  onAttachmentsChanged,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busyAttachmentId, setBusyAttachmentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const canWrite = effectiveRole !== 'viewer';
  const isLead = effectiveRole === 'lead';

  useEffect(() => {
    return () => {
      if (preview?.objectUrl) {
        URL.revokeObjectURL(preview.objectUrl);
      }
    };
  }, [preview]);

  const closePreview = () => {
    if (preview?.objectUrl) {
      URL.revokeObjectURL(preview.objectUrl);
    }
    setPreview(null);
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !canWrite) return;

    setError(null);
    setFeedback(null);
    setUploading(true);
    try {
      const res = await uploadBugAttachmentRequest(
        bugId,
        file,
        workspaceId,
        projectId
      );
      onAttachmentsChanged([...attachments, res.attachment], true);
      setFeedback(`Uploaded evidence "${res.attachment.fileName}".`);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to upload evidence file.'
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDownload = async (attachment: BugAttachmentItem) => {
    setError(null);
    setBusyAttachmentId(attachment.id);
    try {
      const blob = await fetchBugAttachmentBlobRequest(
        bugId,
        attachment.id,
        false,
        workspaceId,
        projectId
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = attachment.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to download attachment.'
      );
    } finally {
      setBusyAttachmentId(null);
    }
  };

  const handlePreview = async (attachment: BugAttachmentItem) => {
    setError(null);
    setBusyAttachmentId(attachment.id);
    try {
      const blob = await fetchBugAttachmentBlobRequest(
        bugId,
        attachment.id,
        true,
        workspaceId,
        projectId
      );
      if (preview?.objectUrl) {
        URL.revokeObjectURL(preview.objectUrl);
      }
      if (attachment.mimeType === 'text/plain' || attachment.mimeType === 'application/json') {
        const text = await blob.text();
        let displayText = text;
        if (attachment.mimeType === 'application/json') {
          try {
            displayText = JSON.stringify(JSON.parse(text), null, 2);
          } catch {
            displayText = text;
          }
        }
        setPreview({
          attachment,
          objectUrl: null,
          textContent: displayText.slice(0, 20000),
        });
      } else {
        const url = URL.createObjectURL(blob);
        setPreview({
          attachment,
          objectUrl: url,
          textContent: null,
        });
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to preview attachment.'
      );
    } finally {
      setBusyAttachmentId(null);
    }
  };

  const handleDelete = async (attachment: BugAttachmentItem) => {
    if (!canWrite) return;
    setError(null);
    setFeedback(null);
    setBusyAttachmentId(attachment.id);
    try {
      await deleteBugAttachmentRequest(
        bugId,
        attachment.id,
        workspaceId,
        projectId
      );
      if (preview?.attachment.id === attachment.id) {
        closePreview();
      }
      onAttachmentsChanged(
        attachments.filter((item) => item.id !== attachment.id),
        false
      );
      setFeedback(`Deleted attachment "${attachment.fileName}".`);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to delete attachment.'
      );
    } finally {
      setBusyAttachmentId(null);
    }
  };

  return (
    <GlassCard variant="glass" padding="lg">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Paperclip className="h-4 w-4 text-[#22D3EE]" />
            <h2 className="text-base font-semibold text-[#F8FAFC]">Evidence Attachments</h2>
            <Badge tone="neutral">{attachments.length}</Badge>
          </div>
          <p className="mt-1 text-xs text-[#A1AFC4]">
            Accepted formats: PNG, JPG, JPEG, MP4, WebM, TXT, LOG, PDF (stored safely in local
            storage).
          </p>
        </div>

        {canWrite && (
          <div>
            <input
              ref={fileInputRef}
              id="evidence-file-input"
              aria-label="Upload evidence file"
              type="file"
              accept=".png,.jpg,.jpeg,.mp4,.webm,.txt,.log,.pdf"
              disabled={uploading}
              onChange={(e) => void handleFileChange(e)}
              className="sr-only"
            />
            <Button
              variant="primary"
              size="sm"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-3.5 w-3.5" />
              {uploading ? 'Uploading evidence...' : 'Upload Evidence'}
            </Button>
          </div>
        )}
      </div>

      {feedback && (
        <div
          role="status"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-3.5 py-2 text-xs text-[#34D399]"
        >
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {feedback}
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="font-medium text-[#34D399]/80 hover:text-[#34D399]"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2 text-xs text-[#F87171]"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="mt-4 space-y-2.5">
        {attachments.length === 0 ? (
          <p className="rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-5 text-center text-sm text-[#A1AFC4]">
            No screenshots, videos, or log files attached yet.
          </p>
        ) : (
          attachments.map((attachment) => {
            const isBusy = busyAttachmentId === attachment.id;
            const canDelete =
              canWrite && (attachment.uploadedBy?.id === currentUserId || isLead);

            return (
              <div
                key={attachment.id}
                className="flex flex-col gap-3 rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.10] bg-white/[0.04]">
                    {renderTypeIcon(attachment.mimeType)}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-[#F8FAFC]">
                      {attachment.fileName}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#718096]">
                      <span className="font-mono text-[#A1AFC4]">{attachment.mimeType}</span>
                      <span>· {formatFileSize(attachment.fileSizeBytes)}</span>
                      {attachment.uploadedBy && (
                        <span>· by {attachment.uploadedBy.fullName}</span>
                      )}
                      <span>· {new Date(attachment.createdAt).toLocaleString()}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {isPreviewSupported(attachment.mimeType) && (
                    <Button
                      variant="subtle"
                      size="sm"
                      disabled={isBusy}
                      aria-label={`Preview ${attachment.fileName}`}
                      onClick={() => void handlePreview(attachment)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Preview
                    </Button>
                  )}
                  <Button
                    variant="subtle"
                    size="sm"
                    disabled={isBusy}
                    aria-label={`Download ${attachment.fileName}`}
                    onClick={() => void handleDownload(attachment)}
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </Button>
                  {canDelete && (
                    <Button
                      variant="subtle"
                      size="sm"
                      disabled={isBusy}
                      aria-label={`Delete attachment ${attachment.fileName}`}
                      onClick={() => void handleDelete(attachment)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                      Delete
                    </Button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {preview && (
        <div className="mt-4 rounded-xl border border-[#22D3EE]/30 bg-[#0B1020] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#67E8F9]">
              Preview: {preview.attachment.fileName}
            </span>
            <Button variant="ghost" size="sm" onClick={closePreview} aria-label="Close preview">
              <X className="h-3.5 w-3.5" />
              Close
            </Button>
          </div>

          {preview.attachment.mimeType.startsWith('image/') && preview.objectUrl && (
            <img
              src={preview.objectUrl}
              alt={preview.attachment.fileName}
              className="max-h-96 rounded-lg border border-white/[0.10] object-contain"
            />
          )}

          {preview.attachment.mimeType.startsWith('video/') && preview.objectUrl && (
            <video
              src={preview.objectUrl}
              controls
              className="max-h-96 w-full rounded-lg border border-white/[0.10]"
            />
          )}

          {preview.attachment.mimeType === 'application/pdf' && preview.objectUrl && (
            <iframe
              title={preview.attachment.fileName}
              src={preview.objectUrl}
              className="h-96 w-full rounded-lg border border-white/[0.10] bg-white"
            />
          )}

          {preview.textContent !== null && (
            <pre className="max-h-72 overflow-auto rounded-lg border border-white/[0.10] bg-[#11182A] p-3 font-mono text-xs text-[#E2E8F0] whitespace-pre-wrap">
              {preview.textContent}
            </pre>
          )}
        </div>
      )}
    </GlassCard>
  );
};
