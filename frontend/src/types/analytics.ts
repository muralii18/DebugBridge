export type AnalyticsRange = '15m' | '1h' | '24h';

export interface AnalyticsWindowPoint {
  windowStart: string;
  windowEnd: string;
  bugsCreated: number;
  bugsCreatedCritical: number;
  bugsCreatedHigh: number;
  bugsCreatedMedium: number;
  bugsCreatedLow: number;
  bugsResolved: number;
  bugsReopened: number;
  statusChanges: number;
  severityChanges: number;
  severityEscalations: number;
  priorityChanges: number;
  assigneeChanges: number;
  commentsAdded: number;
  attachmentsAdded: number;
  reproductionUpdates: number;
  checklistUpdates: number;
  collaborationActivity: number;
  reproductionExecutions: number;
  reproductionPassed: number;
  reproductionFailed: number;
}

export interface AnalyticsSummaryTotals {
  bugsCreated: number;
  bugsCreatedCritical: number;
  bugsCreatedHigh: number;
  bugsCreatedMedium: number;
  bugsCreatedLow: number;
  bugsResolved: number;
  bugsReopened: number;
  statusChanges: number;
  severityChanges: number;
  severityEscalations: number;
  priorityChanges: number;
  assigneeChanges: number;
  commentsAdded: number;
  attachmentsAdded: number;
  reproductionUpdates: number;
  checklistUpdates: number;
  collaborationActivity: number;
  reproductionExecutions: number;
  reproductionPassed: number;
  reproductionFailed: number;
}

export type WorkerFreshnessStatus =
  | 'healthy'
  | 'lagging'
  | 'stale'
  | 'not_started'
  | 'error';

export interface AnalyticsWorkerFreshness {
  workerName: string;
  status: WorkerFreshnessStatus;
  lastProcessedCreatedAt: string | null;
  lastSuccessfulRunAt: string | null;
  totalProcessedEvents: number;
  pendingEvents: number;
  oldestPendingAt: string | null;
  lagSeconds: number | null;
  lastError: string | null;
}

export interface StreamAnalyticsData {
  scope: {
    workspaceId: string;
    projectId: string | null;
    range: AnalyticsRange;
    from: string;
    to: string;
    windowSizeMinutes: 1;
  };
  summary: AnalyticsSummaryTotals;
  series: AnalyticsWindowPoint[];
  freshness: AnalyticsWorkerFreshness;
}

export interface StreamAnalyticsResponse {
  status: 'success';
  analytics: StreamAnalyticsData;
}
