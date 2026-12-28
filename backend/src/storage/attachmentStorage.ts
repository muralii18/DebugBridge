import crypto from 'crypto';
import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';

export type StorageProviderName = 'local' | 's3' | 'gcs' | 'r2';

export interface StoredAttachmentObject {
  provider: StorageProviderName;
  storageKey: string;
  sizeBytes: number;
  checksumSha256: string;
}

export interface SaveAttachmentInput {
  workspaceId: string;
  projectId: string;
  bugId: string;
  extension: string;
  buffer: Buffer;
}

export interface AttachmentStorageProvider {
  readonly providerName: StorageProviderName;
  save(input: SaveAttachmentInput): Promise<StoredAttachmentObject>;
  openReadStream(storageKey: string): Promise<fs.ReadStream>;
  delete(storageKey: string): Promise<void>;
}

const ALLOWED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.mp4',
  '.webm',
  '.txt',
  '.log',
  '.json',
  '.pdf',
]);

const getMaxEvidenceBytes = (): number => {
  const override = Number(process.env.UPLOAD_MAX_BYTES);
  if (Number.isInteger(override) && override > 0) {
    return override;
  }
  return env.upload.maxBytes;
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBM_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

export interface ValidatedEvidenceFile {
  sanitizedFileName: string;
  extension: string;
  canonicalMimeType: string;
  sizeBytes: number;
  checksumSha256: string;
}

/**
 * Sanitizes an uploaded filename to a safe single basename with printable ASCII/UTF-8 characters.
 */
export const sanitizeEvidenceFileName = (originalName: string): string => {
  const base = path.basename(originalName || 'evidence').trim();
  const cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '');
  return cleaned.length > 0 ? cleaned.slice(0, 180) : 'evidence';
};

const isLikelyPlainText = (buffer: Buffer): boolean => {
  // Reject NUL bytes (binary executable/image/archive content) and invalid UTF-8 controls
  for (let i = 0; i < Math.min(buffer.length, 65536); i += 1) {
    const byte = buffer[i];
    if (byte === 0) {
      return false;
    }
  }
  const sample = buffer.subarray(0, 4096).toString('utf8');
  return !sample.includes('\uFFFD');
};

/**
 * Validates extension, declared MIME type, and actual binary magic bytes so
 * spoofed MIME types and unsupported file formats are rejected cleanly.
 */
export const inspectAndValidateEvidenceBuffer = (
  buffer: Buffer,
  originalName: string,
  declaredMimeType: string
): ValidatedEvidenceFile => {
  if (!buffer || buffer.length === 0) {
    throw new AppError('Uploaded file cannot be empty.', 400);
  }

  const maxBytes = getMaxEvidenceBytes();
  if (buffer.length > maxBytes) {
    throw new AppError(
      `Evidence file exceeds maximum allowed size of ${maxBytes} bytes.`,
      413
    );
  }

  const sanitizedFileName = sanitizeEvidenceFileName(originalName);
  const ext = path.extname(sanitizedFileName).toLowerCase();

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new AppError(
      'Unsupported file extension. Allowed: .png, .jpg, .jpeg, .mp4, .webm, .txt, .log, .json, .pdf.',
      400
    );
  }

  const normalizedDeclaredMime = (declaredMimeType || '').split(';')[0].trim().toLowerCase();
  let canonicalMimeType: string;

  if (ext === '.png') {
    if (
      normalizedDeclaredMime &&
      normalizedDeclaredMime !== 'image/png' &&
      normalizedDeclaredMime !== 'application/octet-stream'
    ) {
      throw new AppError('Declared MIME type does not match .png file.', 400);
    }
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_MAGIC)) {
      throw new AppError('File signature is not a valid PNG image.', 400);
    }
    canonicalMimeType = 'image/png';
  } else if (ext === '.jpg' || ext === '.jpeg') {
    if (
      normalizedDeclaredMime &&
      normalizedDeclaredMime !== 'image/jpeg' &&
      normalizedDeclaredMime !== 'image/jpg' &&
      normalizedDeclaredMime !== 'application/octet-stream'
    ) {
      throw new AppError('Declared MIME type does not match JPEG file.', 400);
    }
    if (
      buffer.length < 3 ||
      buffer[0] !== 0xff ||
      buffer[1] !== 0xd8 ||
      buffer[2] !== 0xff
    ) {
      throw new AppError('File signature is not a valid JPEG image.', 400);
    }
    canonicalMimeType = 'image/jpeg';
  } else if (ext === '.pdf') {
    if (
      normalizedDeclaredMime &&
      normalizedDeclaredMime !== 'application/pdf' &&
      normalizedDeclaredMime !== 'application/octet-stream'
    ) {
      throw new AppError('Declared MIME type does not match PDF document.', 400);
    }
    if (buffer.length < 5 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new AppError('File signature is not a valid PDF document.', 400);
    }
    canonicalMimeType = 'application/pdf';
  } else if (ext === '.webm') {
    if (
      normalizedDeclaredMime &&
      normalizedDeclaredMime !== 'video/webm' &&
      normalizedDeclaredMime !== 'audio/webm' &&
      normalizedDeclaredMime !== 'application/octet-stream'
    ) {
      throw new AppError('Declared MIME type does not match WebM video.', 400);
    }
    if (buffer.length < 4 || !buffer.subarray(0, 4).equals(WEBM_MAGIC)) {
      throw new AppError('File signature is not a valid WebM media file.', 400);
    }
    canonicalMimeType = 'video/webm';
  } else if (ext === '.mp4') {
    if (
      normalizedDeclaredMime &&
      normalizedDeclaredMime !== 'video/mp4' &&
      normalizedDeclaredMime !== 'application/octet-stream'
    ) {
      throw new AppError('Declared MIME type does not match MP4 video.', 400);
    }
    if (
      buffer.length < 12 ||
      buffer.subarray(4, 8).toString('ascii') !== 'ftyp'
    ) {
      throw new AppError('File signature is not a valid MP4 video file.', 400);
    }
    canonicalMimeType = 'video/mp4';
  } else if (ext === '.json') {
    if (
      normalizedDeclaredMime &&
      normalizedDeclaredMime !== 'application/json' &&
      normalizedDeclaredMime !== 'text/json' &&
      normalizedDeclaredMime !== 'text/plain' &&
      normalizedDeclaredMime !== 'application/octet-stream'
    ) {
      throw new AppError('Declared MIME type does not match JSON document.', 400);
    }
    if (
      buffer.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || // ELF
      buffer.subarray(0, 2).toString('ascii') === 'MZ' || // PE/EXE
      buffer.subarray(0, 8).equals(PNG_MAGIC) ||
      buffer.subarray(0, 5).toString('ascii') === '%PDF-' ||
      !isLikelyPlainText(buffer)
    ) {
      throw new AppError(
        'Binary or non-UTF8 content cannot be uploaded as a .json file.',
        400
      );
    }
    try {
      JSON.parse(buffer.toString('utf8'));
    } catch {
      throw new AppError('File content is not valid UTF-8 JSON.', 400);
    }
    canonicalMimeType = 'application/json';
  } else {
    // .txt or .log
    if (
      normalizedDeclaredMime &&
      !normalizedDeclaredMime.startsWith('text/') &&
      normalizedDeclaredMime !== 'application/octet-stream' &&
      normalizedDeclaredMime !== 'application/x-log'
    ) {
      throw new AppError('Declared MIME type does not match plain text/log file.', 400);
    }
    if (
      buffer.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || // ELF
      buffer.subarray(0, 2).toString('ascii') === 'MZ' || // PE/EXE
      buffer.subarray(0, 8).equals(PNG_MAGIC) ||
      buffer.subarray(0, 5).toString('ascii') === '%PDF-' ||
      !isLikelyPlainText(buffer)
    ) {
      throw new AppError(
        'Binary or non-UTF8 content cannot be uploaded as a .txt or .log file.',
        400
      );
    }
    canonicalMimeType = 'text/plain';
  }

  const checksumSha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    sanitizedFileName,
    extension: ext,
    canonicalMimeType,
    sizeBytes: buffer.length,
    checksumSha256,
  };
};

/**
 * Local filesystem evidence storage provider scoped safely within the configured upload root.
 * Designed behind AttachmentStorageProvider so object storage (S3/R2/GCS) can be plugged in later.
 */
export class LocalAttachmentStorageProvider implements AttachmentStorageProvider {
  public readonly providerName: StorageProviderName = 'local';
  private readonly customRootDir?: string;

  constructor(customRootDir?: string) {
    this.customRootDir = customRootDir;
  }

  private getRootDir(): string {
    const configured =
      this.customRootDir?.trim() ||
      process.env.UPLOAD_LOCAL_DIR?.trim() ||
      env.upload.localDir;
    return path.resolve(configured);
  }

  private resolveSafePath(storageKey: string): string {
    const rootDir = this.getRootDir();
    const cleanedKey = storageKey.replace(/^[/\\]+/, '');
    const resolved = path.resolve(rootDir, cleanedKey);
    const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;

    if (!resolved.startsWith(rootPrefix)) {
      throw new AppError('Invalid attachment storage key path.', 400);
    }

    return resolved;
  }

  public async save(input: SaveAttachmentInput): Promise<StoredAttachmentObject> {
    const safeExt = ALLOWED_EXTENSIONS.has(input.extension.toLowerCase())
      ? input.extension.toLowerCase()
      : '';
    const storageKey = [
      input.workspaceId,
      input.projectId,
      input.bugId,
      `${crypto.randomUUID()}${safeExt}`,
    ].join('/');

    const targetPath = this.resolveSafePath(storageKey);
    await fsPromises.mkdir(path.dirname(targetPath), { recursive: true });
    await fsPromises.writeFile(targetPath, input.buffer, { mode: 0o644 });

    const checksumSha256 = crypto
      .createHash('sha256')
      .update(input.buffer)
      .digest('hex');

    return {
      provider: this.providerName,
      storageKey,
      sizeBytes: input.buffer.length,
      checksumSha256,
    };
  }

  public async openReadStream(storageKey: string): Promise<fs.ReadStream> {
    const targetPath = this.resolveSafePath(storageKey);
    await fsPromises.access(targetPath, fs.constants.R_OK).catch(() => {
      throw new AppError('Attachment file could not be found in storage.', 404);
    });
    return fs.createReadStream(targetPath);
  }

  public async delete(storageKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    await fsPromises.unlink(targetPath).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') {
        throw err;
      }
    });
  }
}

export const defaultAttachmentStorage: AttachmentStorageProvider =
  new LocalAttachmentStorageProvider();
