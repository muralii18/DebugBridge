import {
  BugReport,
  ProjectOverviewItem,
  RecentActivityItem,
  TeamMemberPreview,
} from '../types/dashboard';

/**
 * Clearly identified sample data for Step 1 UI setup.
 * Live PostgreSQL persistence will replace this dataset in upcoming milestones.
 */
export const SAMPLE_WORKSPACE = {
  name: 'debugbridge-core',
  organization: 'DebugBridge Engineering',
  plan: 'Workspace Preview',
  region: 'us-east-1',
  activeCycle: 'Cycle 14 · Stability & Latency',
};

export const SAMPLE_BUG_REPORTS: BugReport[] = [
  {
    id: 'DB-1042',
    title: 'WebSocket reconnection loop drops queued trace payloads',
    module: 'ingest-gateway',
    project: 'Core Telemetry',
    severity: 'Critical',
    status: 'Open',
    assignee: {
      name: 'Maya Chen',
      initials: 'MC',
      avatarColor: 'bg-[#8B5CF6]',
    },
    updatedAt: '12m ago',
  },
  {
    id: 'DB-1039',
    title: 'Source map resolver times out on nested monorepo chunks',
    module: 'stack-parser',
    project: 'Symbol Engine',
    severity: 'High',
    status: 'In Progress',
    assignee: {
      name: 'Liam Patel',
      initials: 'LP',
      avatarColor: 'bg-[#3B82F6]',
    },
    updatedAt: '41m ago',
  },
  {
    id: 'DB-1035',
    title: 'Diff view syntax highlight shifts line numbers on wrapped JSON',
    module: 'ui-inspector',
    project: 'Web Console',
    severity: 'Medium',
    status: 'In Progress',
    assignee: {
      name: 'Elena Rostova',
      initials: 'ER',
      avatarColor: 'bg-cyan-600',
    },
    updatedAt: '2h ago',
  },
  {
    id: 'DB-1031',
    title: 'Webhook retry backoff ignores 429 Retry-After header',
    module: 'alerts-worker',
    project: 'Core Telemetry',
    severity: 'High',
    status: 'Open',
    assignee: {
      name: 'Marcus Vance',
      initials: 'MV',
      avatarColor: 'bg-indigo-600',
    },
    updatedAt: '4h ago',
  },
  {
    id: 'DB-1028',
    title: 'CSV export truncates multi-line stack traces in Safari',
    module: 'reporting',
    project: 'Web Console',
    severity: 'Low',
    status: 'Resolved',
    assignee: {
      name: 'Maya Chen',
      initials: 'MC',
      avatarColor: 'bg-[#8B5CF6]',
    },
    updatedAt: 'Yesterday',
  },
  {
    id: 'DB-1024',
    title: 'PostgreSQL pool leak during concurrent batch symbol upload',
    module: 'artifact-store',
    project: 'Symbol Engine',
    severity: 'Critical',
    status: 'Resolved',
    assignee: {
      name: 'Liam Patel',
      initials: 'LP',
      avatarColor: 'bg-[#3B82F6]',
    },
    updatedAt: '2d ago',
  },
];

export const SAMPLE_PROJECTS: ProjectOverviewItem[] = [
  {
    id: 'proj-telemetry',
    name: 'Core Telemetry',
    description:
      'High-throughput event ingestion gateway, trace buffering, and real-time webhook alerting.',
    repository: 'debugbridge/core-telemetry',
    environment: 'Production',
    openBugs: 9,
    inProgressBugs: 5,
    resolvedBugs: 42,
    healthStatus: 'Attention',
    team: [
      { name: 'Maya Chen', initials: 'MC', avatarColor: 'bg-[#8B5CF6]' },
      { name: 'Marcus Vance', initials: 'MV', avatarColor: 'bg-indigo-600' },
    ],
    lastUpdated: '12m ago',
  },
  {
    id: 'proj-console',
    name: 'Web Console',
    description:
      'Developer issue workspace, trace diff inspector, and multi-repository analytics views.',
    repository: 'debugbridge/web-console',
    environment: 'Staging',
    openBugs: 4,
    inProgressBugs: 3,
    resolvedBugs: 31,
    healthStatus: 'Healthy',
    team: [
      { name: 'Elena Rostova', initials: 'ER', avatarColor: 'bg-cyan-600' },
      { name: 'Maya Chen', initials: 'MC', avatarColor: 'bg-[#8B5CF6]' },
    ],
    lastUpdated: '2h ago',
  },
  {
    id: 'proj-symbol',
    name: 'Symbol Engine',
    description:
      'Distributed source map resolution, DWARF symbolication, and monorepo artifact caching.',
    repository: 'debugbridge/symbol-engine',
    environment: 'Production',
    openBugs: 3,
    inProgressBugs: 4,
    resolvedBugs: 27,
    healthStatus: 'Healthy',
    team: [
      { name: 'Liam Patel', initials: 'LP', avatarColor: 'bg-[#3B82F6]' },
      { name: 'Elena Rostova', initials: 'ER', avatarColor: 'bg-cyan-600' },
    ],
    lastUpdated: '41m ago',
  },
  {
    id: 'proj-sdk',
    name: 'Node SDK',
    description:
      'Zero-overhead runtime breadcrumbs, unhandled rejection capture, and Express middleware hooks.',
    repository: 'debugbridge/sdk-node',
    environment: 'Release v2.4',
    openBugs: 2,
    inProgressBugs: 2,
    resolvedBugs: 18,
    healthStatus: 'Healthy',
    team: [
      { name: 'Marcus Vance', initials: 'MV', avatarColor: 'bg-indigo-600' },
      { name: 'Liam Patel', initials: 'LP', avatarColor: 'bg-[#3B82F6]' },
    ],
    lastUpdated: '1d ago',
  },
];

export const SAMPLE_TEAM_MEMBERS: TeamMemberPreview[] = [
  {
    id: 'tm-1',
    name: 'Maya Chen',
    role: 'Staff Backend Engineer',
    initials: 'MC',
    avatarColor: 'bg-[#8B5CF6]',
    assignedBugs: 5,
    resolvedThisWeek: 9,
    projects: ['Core Telemetry', 'Web Console'],
    availability: 'Focused',
  },
  {
    id: 'tm-2',
    name: 'Liam Patel',
    role: 'Infrastructure Lead',
    initials: 'LP',
    avatarColor: 'bg-[#3B82F6]',
    assignedBugs: 4,
    resolvedThisWeek: 7,
    projects: ['Symbol Engine', 'Node SDK'],
    availability: 'Online',
  },
  {
    id: 'tm-3',
    name: 'Elena Rostova',
    role: 'Frontend Architect',
    initials: 'ER',
    avatarColor: 'bg-cyan-600',
    assignedBugs: 3,
    resolvedThisWeek: 6,
    projects: ['Web Console', 'Symbol Engine'],
    availability: 'In Review',
  },
  {
    id: 'tm-4',
    name: 'Marcus Vance',
    role: 'Platform Engineer',
    initials: 'MV',
    avatarColor: 'bg-indigo-600',
    assignedBugs: 4,
    resolvedThisWeek: 5,
    projects: ['Core Telemetry', 'Node SDK'],
    availability: 'Online',
  },
];

export const SAMPLE_RECENT_ACTIVITY: RecentActivityItem[] = [
  {
    id: 'act-1',
    actor: 'Maya Chen',
    initials: 'MC',
    avatarColor: 'bg-[#8B5CF6]',
    action: 'flagged critical regression on',
    targetId: 'DB-1042',
    project: 'Core Telemetry',
    timestamp: '12m ago',
    tone: 'error',
  },
  {
    id: 'act-2',
    actor: 'Liam Patel',
    initials: 'LP',
    avatarColor: 'bg-[#3B82F6]',
    action: 'moved issue to In Progress:',
    targetId: 'DB-1039',
    project: 'Symbol Engine',
    timestamp: '41m ago',
    tone: 'violet',
  },
  {
    id: 'act-3',
    actor: 'Elena Rostova',
    initials: 'ER',
    avatarColor: 'bg-cyan-600',
    action: 'linked PR #418 to',
    targetId: 'DB-1035',
    project: 'Web Console',
    timestamp: '2h ago',
    tone: 'blue',
  },
  {
    id: 'act-4',
    actor: 'Maya Chen',
    initials: 'MC',
    avatarColor: 'bg-[#8B5CF6]',
    action: 'verified fix & resolved',
    targetId: 'DB-1028',
    project: 'Web Console',
    timestamp: 'Yesterday',
    tone: 'success',
  },
];

export const SAMPLE_DASHBOARD_METRICS = {
  totalBugs: 148,
  openBugs: 18,
  inProgressBugs: 14,
  resolvedBugs: 116,
  criticalIssues: 2,
};
