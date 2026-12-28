import { NextFunction, Request, Response } from 'express';
import {
  createBugChecklistItem,
  createBugComment,
  deleteBugAttachment,
  deleteBugChecklistItem,
  deleteBugComment,
  listBugActivityEvents,
  listBugAttachments,
  listBugChecklistItems,
  listBugComments,
  openBugAttachmentStream,
  updateBugChecklistItem,
  updateBugComment,
  uploadBugAttachment,
} from '../services/bugCollaboration.service';
import {
  AttachmentStorageProvider,
  sanitizeEvidenceFileName,
} from '../storage/attachmentStorage';
import { AppError } from '../utils/AppError';
import { BugParamsInput } from '../validators/bug.validator';
import {
  BugAttachmentParamsInput,
  BugChecklistParamsInput,
  BugCommentParamsInput,
  CreateBugCommentInput,
  CreateChecklistItemInput,
  UpdateBugCommentInput,
  UpdateChecklistItemInput,
} from '../validators/bugCollaboration.validator';

// Comments
export const listComments = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const comments = await listBugComments(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId
    );
    res.status(200).json({ status: 'success', comments });
  } catch (error) {
    next(error);
  }
};

export const addComment = async (
  req: Request<BugParamsInput, unknown, CreateBugCommentInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const comment = await createBugComment(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body
    );
    res.status(201).json({ status: 'success', comment });
  } catch (error) {
    next(error);
  }
};

export const editComment = async (
  req: Request<BugCommentParamsInput, unknown, UpdateBugCommentInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const comment = await updateBugComment(
      req.params.bugId,
      req.params.commentId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.project.effectiveRole,
      req.body
    );
    res.status(200).json({ status: 'success', comment });
  } catch (error) {
    next(error);
  }
};

export const removeComment = async (
  req: Request<BugCommentParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const result = await deleteBugComment(
      req.params.bugId,
      req.params.commentId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.project.effectiveRole
    );
    res.status(200).json({
      status: 'success',
      deletedCommentId: result.deletedCommentId,
      message: 'Comment deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
};

// Attachments
export const listAttachments = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const attachments = await listBugAttachments(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId
    );
    res.status(200).json({ status: 'success', attachments });
  } catch (error) {
    next(error);
  }
};

export const uploadAttachment = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    if (!req.file) {
      throw new AppError('No evidence file was uploaded under field "file".', 400);
    }

    const storageProvider = req.app.locals?.attachmentStorageProvider as
      | AttachmentStorageProvider
      | undefined;

    const attachment = await uploadBugAttachment(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.file,
      storageProvider
    );

    res.status(201).json({ status: 'success', attachment });
  } catch (error) {
    next(error);
  }
};

export const downloadAttachment = async (
  req: Request<BugAttachmentParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const storageProvider = req.app.locals?.attachmentStorageProvider as
      | AttachmentStorageProvider
      | undefined;

    const { stream, attachment } = await openBugAttachmentStream(
      req.params.bugId,
      req.params.attachmentId,
      req.workspace.workspaceId,
      req.project.projectId,
      storageProvider
    );

    const inlineRequested = req.query.inline === '1' || req.query.inline === 'true';
    const disposition = inlineRequested ? 'inline' : 'attachment';
    const safeDownloadName = sanitizeEvidenceFileName(attachment.fileName).replace(/"/g, '_');

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Type',
      attachment.mimeType === 'text/plain'
        ? 'text/plain; charset=utf-8'
        : attachment.mimeType
    );
    res.setHeader('Content-Length', String(attachment.fileSizeBytes));
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${safeDownloadName}"`
    );

    stream.on('error', (streamError) => {
      if (!res.headersSent) {
        next(streamError);
      } else {
        res.destroy(streamError);
      }
    });

    stream.pipe(res);
  } catch (error) {
    next(error);
  }
};

export const removeAttachment = async (
  req: Request<BugAttachmentParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const storageProvider = req.app.locals?.attachmentStorageProvider as
      | AttachmentStorageProvider
      | undefined;

    const result = await deleteBugAttachment(
      req.params.bugId,
      req.params.attachmentId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.project.effectiveRole,
      storageProvider
    );

    res.status(200).json({
      status: 'success',
      deletedAttachmentId: result.deletedAttachmentId,
      message: 'Attachment deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
};

// Checklists
export const listChecklist = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const data = await listBugChecklistItems(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId
    );
    res.status(200).json({ status: 'success', ...data });
  } catch (error) {
    next(error);
  }
};

export const addChecklistItem = async (
  req: Request<BugParamsInput, unknown, CreateChecklistItemInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const data = await createBugChecklistItem(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body
    );
    res.status(201).json({ status: 'success', ...data });
  } catch (error) {
    next(error);
  }
};

export const editChecklistItem = async (
  req: Request<BugChecklistParamsInput, unknown, UpdateChecklistItemInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const data = await updateBugChecklistItem(
      req.params.bugId,
      req.params.itemId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body
    );
    res.status(200).json({ status: 'success', ...data });
  } catch (error) {
    next(error);
  }
};

export const removeChecklistItem = async (
  req: Request<BugChecklistParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const data = await deleteBugChecklistItem(
      req.params.bugId,
      req.params.itemId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId
    );
    res.status(200).json({ status: 'success', ...data });
  } catch (error) {
    next(error);
  }
};

// Activity Timeline
export const listActivity = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }
    const activityEvents = await listBugActivityEvents(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId
    );
    res.status(200).json({ status: 'success', activityEvents });
  } catch (error) {
    next(error);
  }
};
