export type ProjectRole = 'lead' | 'contributor' | 'triager' | 'viewer';
export type ProjectHealthStatus = 'healthy' | 'attention' | 'critical';

export interface ProjectBugCounts {
  total: number;
  open: number;
  inProgress: number;
  resolved: number;
  critical: number;
}

export interface ProjectSummary {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  issuePrefix: string;
  nextIssueNumber: number;
  description: string | null;
  repositorySlug: string | null;
  environment: string;
  healthStatus: ProjectHealthStatus;
  createdBy: string | null;
  createdByName: string | null;
  effectiveRole: ProjectRole;
  memberCount: number;
  bugCounts: ProjectBugCounts;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectPayload {
  name: string;
  issuePrefix?: string;
  description?: string;
  repositorySlug?: string;
  environment?: string;
  healthStatus?: ProjectHealthStatus;
}

export interface UpdateProjectPayload {
  name?: string;
  issuePrefix?: string;
  description?: string | null;
  repositorySlug?: string | null;
  environment?: string;
  healthStatus?: ProjectHealthStatus;
}

export interface ProjectMemberSummary {
  id: string;
  projectId: string;
  workspaceId: string;
  userId: string;
  email: string;
  fullName: string;
  initials: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  jobTitle: string | null;
  role: ProjectRole;
  workspaceRole: 'owner' | 'admin' | 'member' | 'viewer';
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMemberOption {
  userId: string;
  email: string;
  fullName: string;
  initials: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  jobTitle: string | null;
  role: 'owner' | 'admin' | 'member' | 'viewer';
  status?: 'invited' | 'active' | 'suspended';
  joinedAt: string | null;
  createdAt?: string;
}

export interface AddProjectMemberPayload {
  userId: string;
  role: ProjectRole;
}

export interface UpdateProjectMemberRolePayload {
  role: ProjectRole;
}

export interface ProjectsListResponse {
  status: 'success';
  projects: ProjectSummary[];
}

export interface ProjectDetailResponse {
  status: 'success';
  project: ProjectSummary;
}

export interface ArchiveProjectResponse {
  status: 'success';
  archivedProject: {
    id: string;
    workspaceId: string;
    name: string;
    slug: string;
    issuePrefix: string;
    archivedAt: string;
  };
  message: string;
}

export interface WorkspaceMembersResponse {
  status: 'success';
  members: WorkspaceMemberOption[];
}

export interface ProjectMembersResponse {
  status: 'success';
  members: ProjectMemberSummary[];
}

export interface ProjectMemberDetailResponse {
  status: 'success';
  member: ProjectMemberSummary;
}

export interface RemoveProjectMemberResponse {
  status: 'success';
  removedUserId: string;
  message: string;
}
