import { WorkspaceMemberOption } from './project';

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';
export type InvitationRole = 'admin' | 'member' | 'viewer';

export interface WorkspaceInvitationSummary {
  id: string;
  workspaceId: string;
  email: string;
  role: InvitationRole;
  status: 'pending';
  invitedBy: string | null;
  invitedByName: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface CreateWorkspaceInvitationPayload {
  email: string;
  role: InvitationRole;
}

export interface CreateWorkspaceInvitationResponse {
  status: 'success';
  invitation: WorkspaceInvitationSummary;
  delivery: {
    mode: 'development_link' | 'disabled';
    inviteLink?: string;
    note: string;
  };
}

export interface WorkspaceInvitationsListResponse {
  status: 'success';
  invitations: WorkspaceInvitationSummary[];
}

export interface RevokeWorkspaceInvitationResponse {
  status: 'success';
  revokedInvitationId: string;
  message: string;
}

export interface AcceptWorkspaceInvitationResponse {
  status: 'success';
  workspace: {
    id: string;
    name: string;
    slug: string;
    role: WorkspaceRole;
  };
  member: WorkspaceMemberOption;
  message: string;
}

export interface WorkspaceMemberMutationResponse {
  status: 'success';
  member: WorkspaceMemberOption;
}

export interface RemoveWorkspaceMemberResponse {
  status: 'success';
  removedUserId: string;
  message: string;
}
