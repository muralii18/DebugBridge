export type BugSeverity = 'critical' | 'high' | 'medium' | 'low';
export type BugPriority = 'urgent' | 'high' | 'medium' | 'low';
export type BugStatus = 'open' | 'in_progress' | 'resolved' | 'closed';

export interface BugUserSummary {
  id: string;
  email: string;
  fullName: string;
  initials: string;
  avatarColor: string | null;
}

export interface BugReproStep {
  id: string;
  bugReportId: string;
  stepOrder: number;
  instruction: string;
  expectedResult: string | null;
  actualResult: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BugActivityItem {
  id: string;
  eventType: string;
  fieldName: string | null;
  oldValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  actor: BugUserSummary | null;
  createdAt: string;
}

export interface BugSummary {
  id: string;
  workspaceId: string;
  projectId: string;
  projectName: string;
  projectIssuePrefix: string;
  issueNumber: number;
  issueKey: string;
  title: string;
  description: string | null;
  moduleName: string | null;
  severity: BugSeverity;
  priority: BugPriority;
  status: BugStatus;
  expectedResult: string | null;
  actualResult: string | null;
  environment: string | null;
  reporter: BugUserSummary | null;
  assignee: BugUserSummary | null;
  reproStepCount: number;
  resolvedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BugDetail extends BugSummary {
  reproductionSteps: BugReproStep[];
  activityEvents: BugActivityItem[];
}

export interface BugPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListBugsParams {
  page?: number;
  limit?: number;
  status?: BugStatus;
  severity?: BugSeverity;
  priority?: BugPriority;
  search?: string;
  assigneeId?: string;
}

export interface InitialReproStepInput {
  instruction: string;
  expectedResult?: string;
  actualResult?: string;
}

export interface CreateBugPayload {
  title: string;
  description?: string;
  severity?: BugSeverity;
  priority?: BugPriority;
  expectedResult?: string;
  actualResult?: string;
  environment?: string;
  moduleName?: string;
  reproductionSteps?: InitialReproStepInput[];
}

export interface UpdateBugPayload {
  title?: string;
  description?: string | null;
  severity?: BugSeverity;
  priority?: BugPriority;
  expectedResult?: string | null;
  actualResult?: string | null;
  environment?: string | null;
  moduleName?: string | null;
}

export interface CreateReproStepPayload {
  instruction: string;
  expectedResult?: string;
  actualResult?: string;
  stepOrder?: number;
}

export interface UpdateReproStepPayload {
  instruction?: string;
  expectedResult?: string | null;
  actualResult?: string | null;
  stepOrder?: number;
}

export interface BugsListResponse {
  status: 'success';
  bugs: BugSummary[];
  pagination: BugPagination;
}

export interface BugDetailResponse {
  status: 'success';
  bug: BugDetail;
}

export interface ReproStepsResponse {
  status: 'success';
  steps: BugReproStep[];
}

export interface BugCommentItem {
  id: string;
  bugReportId: string;
  parentCommentId: string | null;
  body: string;
  author: BugUserSummary | null;
  editedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BugCommentsResponse {
  status: 'success';
  comments: BugCommentItem[];
}

export interface BugCommentDetailResponse {
  status: 'success';
  comment: BugCommentItem;
}

export interface BugAttachmentItem {
  id: string;
  workspaceId: string;
  bugReportId: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  storageProvider: 'local' | 's3' | 'gcs' | 'r2';
  checksumSha256: string | null;
  uploadedBy: BugUserSummary | null;
  createdAt: string;
}

export interface BugAttachmentsResponse {
  status: 'success';
  attachments: BugAttachmentItem[];
}

export interface BugAttachmentDetailResponse {
  status: 'success';
  attachment: BugAttachmentItem;
}

export interface BugChecklistItem {
  id: string;
  bugReportId: string;
  title: string;
  position: number;
  isCompleted: boolean;
  completedBy: BugUserSummary | null;
  completedAt: string | null;
  createdBy: BugUserSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface BugChecklistSummary {
  total: number;
  completed: number;
}

export interface BugChecklistResponse {
  status: 'success';
  items: BugChecklistItem[];
  summary: BugChecklistSummary;
}

export interface BugActivityResponse {
  status: 'success';
  activityEvents: BugActivityItem[];
}

export interface SoftDeleteBugResponse {
  status: 'success';
  deletedBugId: string;
  issueKey: string;
  message: string;
}

export interface BugSimilaritySearchPayload {
  title?: string;
  description?: string;
  expectedResult?: string;
  actualResult?: string;
  moduleName?: string;
  excludeBugId?: string;
  topK?: number;
  minSimilarity?: number;
}

export interface SimilarBugMatch {
  bugId: string;
  issueKey: string;
  title: string;
  status: BugStatus;
  severity: BugSeverity;
  priority: BugPriority;
  score: number;
  createdAt: string;
}

export interface BugSimilaritySearchResponse {
  status: 'success';
  matches: SimilarBugMatch[];
  evaluatedCandidates: number;
  totalMatches: number;
}

export type BugClassificationCategory =
  | 'authentication_authorization'
  | 'api_backend_errors'
  | 'database_issues'
  | 'ui_frontend_issues'
  | 'performance_issues'
  | 'security_issues'
  | 'file_upload_storage'
  | 'realtime_communication'
  | 'other_unclassified';

export interface BugClassificationPayload {
  title: string;
  description: string;
  expected_result?: string;
  actual_result?: string;
  top_k?: number;
}

export interface BugCategoryPrediction {
  category: string;
  confidence: number;
}

export interface BugClassificationPredictionResult {
  status: 'classified' | 'uncertain';
  predictedCategory: string | null;
  topCandidateCategory: string | null;
  confidence: number;
  isUncertain: boolean;
  uncertaintyReason: string | null;
  predictions: BugCategoryPrediction[];
  trainedOnSyntheticData: boolean;
}

export interface BugClassificationResponse {
  status: 'success';
  classification: BugClassificationPredictionResult;
}

export const AUTOMATION_ACTION_TYPES = [
  'navigate',
  'click',
  'fill',
  'select_option',
  'press_key',
  'wait_for_visible',
  'capture_screenshot',
  'assert_visible',
  'assert_text',
] as const;

export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number];

export interface AutomationBaseStepInput {
  stepOrder?: number;
  sourceStepId?: string;
  instruction?: string;
  expectedResult?: string;
  actualResult?: string;
}

export interface AutomationNavigateStep extends AutomationBaseStepInput {
  action: 'navigate';
  url: string;
}

export interface AutomationClickStep extends AutomationBaseStepInput {
  action: 'click';
  selector: string;
}

export interface AutomationFillStep extends AutomationBaseStepInput {
  action: 'fill';
  selector: string;
  value: string;
  sensitive?: boolean;
}

export interface AutomationSelectOptionStep extends AutomationBaseStepInput {
  action: 'select_option';
  selector: string;
  value: string;
}

export interface AutomationPressKeyStep extends AutomationBaseStepInput {
  action: 'press_key';
  key: string;
  selector?: string;
}

export interface AutomationWaitForVisibleStep extends AutomationBaseStepInput {
  action: 'wait_for_visible';
  selector: string;
}

export interface AutomationCaptureScreenshotStep extends AutomationBaseStepInput {
  action: 'capture_screenshot';
  label?: string;
}

export interface AutomationAssertVisibleStep extends AutomationBaseStepInput {
  action: 'assert_visible';
  selector: string;
}

export interface AutomationAssertTextStep extends AutomationBaseStepInput {
  action: 'assert_text';
  selector: string;
  expectedText: string;
}

export type AutomationStepInput =
  | AutomationNavigateStep
  | AutomationClickStep
  | AutomationFillStep
  | AutomationSelectOptionStep
  | AutomationPressKeyStep
  | AutomationWaitForVisibleStep
  | AutomationCaptureScreenshotStep
  | AutomationAssertVisibleStep
  | AutomationAssertTextStep;

export interface AutomationExecutionOptions {
  perStepTimeoutMs?: number;
  maxExecutionMs?: number;
  captureScreenshotPerStep?: boolean;
  captureScreenshotOnFailure?: boolean;
  captureFinalScreenshot?: boolean;
  captureTrace?: boolean;
}

export interface BugReproductionRunPayload {
  targetUrl: string;
  steps: AutomationStepInput[];
  options?: AutomationExecutionOptions;
}

export type BugReproductionStatus = 'passed' | 'failed' | 'timed_out' | 'blocked';

export type BugReproductionOutcome =
  | 'completed'
  | 'assertion_failed'
  | 'execution_failed'
  | 'timed_out'
  | 'blocked';

export type EvidencePersistenceStatus =
  | 'persisted'
  | 'partial_failure'
  | 'failed'
  | 'skipped';

export type PersistedArtifactStorageStatus =
  | 'persisted'
  | 'failed'
  | 'ephemeral_only';

export type AutomationDiagnosticType =
  | 'page_error'
  | 'console_error'
  | 'request_failed'
  | 'http_error'
  | 'security_blocked';

export interface AutomationDiagnosticEventItem {
  type: AutomationDiagnosticType;
  timestamp: string;
  message: string;
  url?: string;
  method?: string;
  statusCode?: number;
  resourceType?: string;
}

export interface AutomationStepResultItem {
  stepIndex: number;
  stepOrder: number;
  sourceStepId?: string;
  action: AutomationActionType;
  instruction?: string;
  status: 'passed' | 'failed' | 'blocked';
  durationMs: number;
  errorMessage?: string;
}

export type ReproductionArtifactType =
  | 'screenshot'
  | 'execution_log'
  | 'diagnostics'
  | 'trace';

export interface PersistedReproductionArtifactItem {
  attachmentId: string | null;
  artifactType: ReproductionArtifactType;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string | null;
  label?: string;
  stepOrder?: number;
  storageStatus: PersistedArtifactStorageStatus;
  downloadPath: string | null;
  error?: string;
}

export interface BugReproductionRunSummary {
  runId: string;
  bugId: string;
  projectId: string;
  status: BugReproductionStatus;
  outcome: BugReproductionOutcome;
  evidencePersistenceStatus: EvidencePersistenceStatus;
  advisoryNotice: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  stepsTotal: number;
  stepsCompleted: number;
  stepResults: AutomationStepResultItem[];
  failedStep: AutomationStepResultItem | null;
  diagnostics: AutomationDiagnosticEventItem[];
  artifacts: PersistedReproductionArtifactItem[];
  failureSummary: string | null;
}

export interface BugReproductionRunResponse {
  status: 'success';
  run: BugReproductionRunSummary;
}
