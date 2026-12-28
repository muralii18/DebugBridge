export type BugStatus = 'Open' | 'In Progress' | 'Resolved';

export type BugSeverity = 'Critical' | 'High' | 'Medium' | 'Low';

export interface BugReport {
  id: string;
  title: string;
  module: string;
  project: string;
  severity: BugSeverity;
  status: BugStatus;
  assignee: {
    name: string;
    initials: string;
    avatarColor: string;
  };
  updatedAt: string;
}

export interface ProjectOverviewItem {
  id: string;
  name: string;
  description?: string;
  repository: string;
  environment: string;
  openBugs: number;
  inProgressBugs: number;
  resolvedBugs: number;
  healthStatus: 'Healthy' | 'Attention' | 'Critical';
  team?: Array<{
    name: string;
    initials: string;
    avatarColor: string;
  }>;
  lastUpdated: string;
}

export interface TeamMemberPreview {
  id: string;
  name: string;
  role: string;
  initials: string;
  avatarColor: string;
  assignedBugs: number;
  resolvedThisWeek: number;
  projects?: string[];
  availability?: 'Online' | 'Focused' | 'In Review';
}

export interface RecentActivityItem {
  id: string;
  actor: string;
  initials: string;
  avatarColor: string;
  action: string;
  targetId: string;
  project: string;
  timestamp: string;
  tone: 'violet' | 'blue' | 'success' | 'warning' | 'error';
}

export interface HealthApiResponse {
  server: {
    status: 'up';
    environment: string;
    uptimeSeconds: number;
    timestamp: string;
  };
  database: {
    status: 'connected' | 'disconnected' | 'unconfigured';
    connected: boolean;
    latencyMs?: number;
    message?: string;
  };
}
