export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  initials: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  jobTitle: string | null;
  availability: string;
  emailVerifiedAt: string | null;
  createdAt: string;
}

export interface UserWorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  organizationName: string | null;
  region: string;
  planTier: string;
  role: 'owner' | 'admin' | 'member' | 'viewer';
  joinedAt: string | null;
  memberCount?: number;
  projectCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateWorkspacePayload {
  name: string;
  description?: string;
  organizationName?: string;
  region?: string;
}

export interface UpdateWorkspacePayload {
  name?: string;
  description?: string | null;
  organizationName?: string | null;
  region?: string;
}

export interface WorkspacesListResponse {
  status: 'success';
  workspaces: UserWorkspaceSummary[];
}

export interface WorkspaceDetailResponse {
  status: 'success';
  workspace: UserWorkspaceSummary;
}

export interface ArchiveWorkspaceResponse {
  status: 'success';
  archivedWorkspace: {
    id: string;
    name: string;
    slug: string;
    archivedAt: string;
  };
  message: string;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface RegisterPayload {
  email: string;
  password: string;
  fullName: string;
  jobTitle?: string;
}

export interface AuthSessionResponse {
  status: 'success';
  accessToken: string;
  csrfToken?: string;
  user: AuthUser;
}

export interface MeResponse {
  status: 'success';
  user: AuthUser;
  workspaces: UserWorkspaceSummary[];
}

export interface LogoutResponse {
  status: 'success';
  message: string;
  revokedCount?: number;
}

/**
 * Safe client-facing session metadata (IP addresses intentionally omitted from UI state).
 */
export interface AuthSessionItem {
  id: string;
  isCurrent: boolean;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface AuthSessionsListResponse {
  status: 'success';
  sessions: AuthSessionItem[];
}

export interface RevokeAuthSessionResponse {
  status: 'success';
  revoked: boolean;
  message: string;
}

export interface ApiValidationErrorDetail {
  field: string;
  message: string;
}
