import {
  ApiValidationErrorDetail,
  ArchiveWorkspaceResponse,
  AuthSessionResponse,
  AuthSessionsListResponse,
  CreateWorkspacePayload,
  LoginPayload,
  LogoutResponse,
  MeResponse,
  RegisterPayload,
  RevokeAuthSessionResponse,
  UpdateWorkspacePayload,
  WorkspaceDetailResponse,
  WorkspacesListResponse,
} from '../types/auth';
import { HealthApiResponse } from '../types/dashboard';
import { AnalyticsRange, StreamAnalyticsResponse } from '../types/analytics';
import {
  BugRoomLookupResponse,
  CloseRoomResponse,
  RoomDetailResponse,
  RoomHistoryResponse,
  RoomMessagesResponse,
} from '../types/room';
import {
  BugActivityResponse,
  BugAttachmentDetailResponse,
  BugAttachmentsResponse,
  BugChecklistResponse,
  BugClassificationPayload,
  BugClassificationResponse,
  BugCommentDetailResponse,
  BugCommentsResponse,
  BugDetailResponse,
  BugReproductionRunPayload,
  BugReproductionRunResponse,
  BugSimilaritySearchPayload,
  BugSimilaritySearchResponse,
  BugsListResponse,
  BugStatus,
  CreateBugPayload,
  CreateReproStepPayload,
  ListBugsParams,
  ReproStepsResponse,
  SoftDeleteBugResponse,
  UpdateBugPayload,
  UpdateReproStepPayload,
} from '../types/bug';
import {
  AcceptWorkspaceInvitationResponse,
  CreateWorkspaceInvitationPayload,
  CreateWorkspaceInvitationResponse,
  RemoveWorkspaceMemberResponse,
  RevokeWorkspaceInvitationResponse,
  WorkspaceInvitationsListResponse,
  WorkspaceMemberMutationResponse,
  WorkspaceRole,
} from '../types/workspaceMember';
import {
  AddProjectMemberPayload,
  ArchiveProjectResponse,
  CreateProjectPayload,
  ProjectDetailResponse,
  ProjectMemberDetailResponse,
  ProjectMembersResponse,
  ProjectsListResponse,
  RemoveProjectMemberResponse,
  UpdateProjectMemberRolePayload,
  UpdateProjectPayload,
  WorkspaceMembersResponse,
} from '../types/project';

const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') || '';

const CSRF_COOKIE_NAME = 'db_csrf_token';

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly errors?: ApiValidationErrorDetail[];

  constructor(message: string, statusCode: number, errors?: ApiValidationErrorDetail[]) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.errors = errors;
  }
}

/**
 * In-memory token store (never persisted to localStorage or sessionStorage).
 * authEpoch prevents stale in-flight refresh responses from restoring a token after logout.
 */
let inMemoryAccessToken: string | null = null;
let inMemoryCsrfToken: string | null = null;
let authEpoch = 0;
let refreshInFlight: Promise<string | null> | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export const setInMemoryAccessToken = (token: string | null): void => {
  inMemoryAccessToken = token;
};

export const getInMemoryAccessToken = (): string | null => inMemoryAccessToken;

export const bumpAuthEpochAndClearToken = (): void => {
  authEpoch += 1;
  inMemoryAccessToken = null;
  inMemoryCsrfToken = null;
  refreshInFlight = null;
};

export const setOnUnauthorizedHandler = (handler: (() => void) | null): void => {
  onUnauthorizedCallback = handler;
};

/**
 * Reads the non-HTTP-only CSRF cookie (never accesses the HTTP-only refresh cookie).
 */
export const getCsrfTokenFromCookie = (): string | null => {
  if (typeof document === 'undefined' || !document.cookie) {
    return null;
  }

  const pairs = document.cookie.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = pair.slice(0, eqIndex).trim();
    if (key === CSRF_COOKIE_NAME) {
      return decodeURIComponent(pair.slice(eqIndex + 1).trim());
    }
  }
  return null;
};

/**
 * Prefers the readable CSRF cookie (same-origin / Vercel /api rewrite mode) and falls
 * back to the in-memory CSRF token returned by login/register/refresh JSON responses
 * when the frontend calls a cross-origin API where document.cookie cannot read the cookie.
 */
const getEffectiveCsrfToken = (): string | null =>
  getCsrfTokenFromCookie() || inMemoryCsrfToken;

const parseErrorResponse = async (response: Response): Promise<ApiError> => {
  let message = `Request failed with HTTP ${response.status}`;
  let errors: ApiValidationErrorDetail[] | undefined;

  try {
    const data = (await response.json()) as {
      message?: string;
      errors?: ApiValidationErrorDetail[];
    };
    if (typeof data.message === 'string' && data.message.trim().length > 0) {
      message = data.message;
    }
    if (Array.isArray(data.errors)) {
      errors = data.errors;
    }
  } catch {
    // Non-JSON error response; keep HTTP status fallback
  }

  return new ApiError(message, response.status, errors);
};

/**
 * Single-flight refresh call using POST /api/auth/refresh.
 * Concurrent callers share one network request so token rotation cannot race.
 */
export const performSingleFlightRefresh = async (): Promise<string | null> => {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  const startedEpoch = authEpoch;

  const executeRefresh = async (): Promise<string | null> => {
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      const csrfToken = getEffectiveCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }

      const response = await fetch(`${API_BASE_URL}/api/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers,
      });

      // Discard stale refresh if logout or a new login happened while in flight
      if (startedEpoch !== authEpoch) {
        return null;
      }

      if (!response.ok) {
        inMemoryAccessToken = null;
        inMemoryCsrfToken = null;
        onUnauthorizedCallback?.();
        return null;
      }

      const data = (await response.json()) as AuthSessionResponse;
      if (startedEpoch !== authEpoch) {
        return null;
      }

      inMemoryAccessToken = data.accessToken;
      if (typeof data.csrfToken === 'string' && data.csrfToken.trim().length > 0) {
        inMemoryCsrfToken = data.csrfToken.trim();
      }
      return data.accessToken;
    } catch {
      if (startedEpoch === authEpoch) {
        inMemoryAccessToken = null;
        inMemoryCsrfToken = null;
      }
      return null;
    }
  };

  const currentPromise = executeRefresh().finally(() => {
    if (refreshInFlight === currentPromise) {
      refreshInFlight = null;
    }
  });

  refreshInFlight = currentPromise;
  return currentPromise;
};

interface ApiFetchOptions extends RequestInit {
  requiresAuth?: boolean;
  requiresCsrf?: boolean;
  allowRefreshRetry?: boolean;
  _isRetry?: boolean;
}

const executeAuthorizedFetch = async (
  path: string,
  options: ApiFetchOptions = {},
  defaultAccept = 'application/json'
): Promise<Response> => {
  const {
    requiresAuth = true,
    requiresCsrf = false,
    allowRefreshRetry = true,
    _isRetry = false,
    headers: customHeaders,
    ...fetchInit
  } = options;

  const headers = new Headers(customHeaders);
  if (!headers.has('Accept')) {
    headers.set('Accept', defaultAccept);
  }
  if (
    fetchInit.body &&
    !(fetchInit.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  if (requiresAuth && inMemoryAccessToken) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }

  if (requiresCsrf) {
    const csrfToken = getEffectiveCsrfToken();
    if (csrfToken) {
      headers.set('X-CSRF-Token', csrfToken);
    }
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...fetchInit,
    credentials: 'include',
    headers,
  });

  if (
    response.status === 401 &&
    requiresAuth &&
    allowRefreshRetry &&
    !_isRetry
  ) {
    const newToken = await performSingleFlightRefresh();
    if (newToken) {
      return executeAuthorizedFetch(
        path,
        {
          ...options,
          _isRetry: true,
        },
        defaultAccept
      );
    }
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return response;
};

/**
 * Centralized Fetch API wrapper supporting credentials, Bearer access tokens,
 * CSRF headers, and at-most-once single-flight silent refresh on 401.
 */
export const apiFetch = async <T>(
  path: string,
  options: ApiFetchOptions = {}
): Promise<T> => {
  const response = await executeAuthorizedFetch(path, options, 'application/json');
  return (await response.json()) as T;
};

const apiFetchBlob = async (
  path: string,
  options: ApiFetchOptions = {}
): Promise<Blob> => {
  const response = await executeAuthorizedFetch(path, options, '*/*');
  return response.blob();
};

/**
 * Fetches server health and PostgreSQL connectivity statuses from GET /api/health.
 */
export const fetchHealthStatus = async (signal?: AbortSignal): Promise<HealthApiResponse> => {
  return apiFetch<HealthApiResponse>('/api/health', {
    method: 'GET',
    requiresAuth: false,
    allowRefreshRetry: false,
    signal,
  });
};

export const loginRequest = async (payload: LoginPayload): Promise<AuthSessionResponse> => {
  authEpoch += 1;
  refreshInFlight = null;

  const data = await apiFetch<AuthSessionResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
    requiresAuth: false,
    allowRefreshRetry: false,
  });
  inMemoryAccessToken = data.accessToken;
  inMemoryCsrfToken =
    typeof data.csrfToken === 'string' && data.csrfToken.trim().length > 0
      ? data.csrfToken.trim()
      : null;
  return data;
};

export const registerRequest = async (
  payload: RegisterPayload
): Promise<AuthSessionResponse> => {
  authEpoch += 1;
  refreshInFlight = null;

  const data = await apiFetch<AuthSessionResponse>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
    requiresAuth: false,
    allowRefreshRetry: false,
  });
  inMemoryAccessToken = data.accessToken;
  inMemoryCsrfToken =
    typeof data.csrfToken === 'string' && data.csrfToken.trim().length > 0
      ? data.csrfToken.trim()
      : null;
  return data;
};

export const fetchCurrentUserRequest = async (): Promise<MeResponse> => {
  return apiFetch<MeResponse>('/api/auth/me', {
    method: 'GET',
    requiresAuth: true,
    allowRefreshRetry: true,
  });
};

export const logoutRequest = async (capturedToken: string | null): Promise<LogoutResponse> => {
  const headers: Record<string, string> = {};
  if (capturedToken) {
    headers.Authorization = `Bearer ${capturedToken}`;
  }
  return apiFetch<LogoutResponse>('/api/auth/logout', {
    method: 'POST',
    headers,
    requiresAuth: false,
    requiresCsrf: true,
    allowRefreshRetry: false,
  });
};

export const logoutAllRequest = async (): Promise<LogoutResponse> => {
  return apiFetch<LogoutResponse>('/api/auth/logout-all', {
    method: 'POST',
    requiresAuth: true,
    requiresCsrf: true,
    allowRefreshRetry: true,
  });
};

/**
 * Fetches active (non-revoked, non-expired) sessions for the authenticated user.
 * Intentionally omits ipAddress from returned objects so IP addresses are never exposed in UI state.
 */
export const fetchAuthSessionsRequest = async (
  signal?: AbortSignal
): Promise<AuthSessionsListResponse> => {
  const data = await apiFetch<{
    status: 'success';
    sessions: Array<{
      id: string;
      isCurrent: boolean;
      userAgent: string | null;
      createdAt: string;
      expiresAt: string;
    }>;
  }>('/api/auth/sessions', {
    method: 'GET',
    requiresAuth: true,
    allowRefreshRetry: true,
    signal,
  });

  return {
    status: 'success',
    sessions: data.sessions.map((session) => ({
      id: session.id,
      isCurrent: Boolean(session.isCurrent),
      userAgent: session.userAgent ?? null,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
    })),
  };
};

/**
 * Revokes a selected session owned by the authenticated user.
 */
export const revokeAuthSessionRequest = async (
  sessionId: string
): Promise<RevokeAuthSessionResponse> => {
  return apiFetch<RevokeAuthSessionResponse>(
    `/api/auth/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'DELETE',
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchWorkspacesRequest = async (): Promise<WorkspacesListResponse> => {
  return apiFetch<WorkspacesListResponse>('/api/workspaces', {
    method: 'GET',
    requiresAuth: true,
    allowRefreshRetry: true,
  });
};

export const createWorkspaceRequest = async (
  payload: CreateWorkspacePayload
): Promise<WorkspaceDetailResponse> => {
  return apiFetch<WorkspaceDetailResponse>('/api/workspaces', {
    method: 'POST',
    body: JSON.stringify(payload),
    requiresAuth: true,
    requiresCsrf: true,
    allowRefreshRetry: true,
  });
};

export const fetchWorkspaceDetailRequest = async (
  workspaceId: string
): Promise<WorkspaceDetailResponse> => {
  return apiFetch<WorkspaceDetailResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
    method: 'GET',
    requiresAuth: true,
    allowRefreshRetry: true,
  });
};

export const updateWorkspaceRequest = async (
  workspaceId: string,
  payload: UpdateWorkspacePayload
): Promise<WorkspaceDetailResponse> => {
  return apiFetch<WorkspaceDetailResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
    requiresAuth: true,
    requiresCsrf: true,
    allowRefreshRetry: true,
  });
};

export const archiveWorkspaceRequest = async (
  workspaceId: string
): Promise<ArchiveWorkspaceResponse> => {
  return apiFetch<ArchiveWorkspaceResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/archive`,
    {
      method: 'POST',
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

const workspaceHeaders = (workspaceId?: string | null): Record<string, string> =>
  workspaceId ? { 'X-Workspace-Id': workspaceId } : {};

export const fetchWorkspaceProjectsRequest = async (
  workspaceId: string
): Promise<ProjectsListResponse> => {
  return apiFetch<ProjectsListResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/projects`,
    {
      method: 'GET',
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const createProjectRequest = async (
  workspaceId: string,
  payload: CreateProjectPayload
): Promise<ProjectDetailResponse> => {
  return apiFetch<ProjectDetailResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/projects`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchWorkspaceMembersRequest = async (
  workspaceId: string
): Promise<WorkspaceMembersResponse> => {
  return apiFetch<WorkspaceMembersResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
    {
      method: 'GET',
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchProjectDetailRequest = async (
  projectId: string,
  workspaceId?: string | null
): Promise<ProjectDetailResponse> => {
  return apiFetch<ProjectDetailResponse>(
    `/api/projects/${encodeURIComponent(projectId)}`,
    {
      method: 'GET',
      headers: workspaceHeaders(workspaceId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const updateProjectRequest = async (
  projectId: string,
  payload: UpdateProjectPayload,
  workspaceId?: string | null
): Promise<ProjectDetailResponse> => {
  return apiFetch<ProjectDetailResponse>(
    `/api/projects/${encodeURIComponent(projectId)}`,
    {
      method: 'PATCH',
      headers: workspaceHeaders(workspaceId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const archiveProjectRequest = async (
  projectId: string,
  workspaceId?: string | null
): Promise<ArchiveProjectResponse> => {
  return apiFetch<ArchiveProjectResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/archive`,
    {
      method: 'POST',
      headers: workspaceHeaders(workspaceId),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchProjectMembersRequest = async (
  projectId: string,
  workspaceId?: string | null
): Promise<ProjectMembersResponse> => {
  return apiFetch<ProjectMembersResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/members`,
    {
      method: 'GET',
      headers: workspaceHeaders(workspaceId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const addProjectMemberRequest = async (
  projectId: string,
  payload: AddProjectMemberPayload,
  workspaceId?: string | null
): Promise<ProjectMemberDetailResponse> => {
  return apiFetch<ProjectMemberDetailResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/members`,
    {
      method: 'POST',
      headers: workspaceHeaders(workspaceId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const updateProjectMemberRoleRequest = async (
  projectId: string,
  userId: string,
  payload: UpdateProjectMemberRolePayload,
  workspaceId?: string | null
): Promise<ProjectMemberDetailResponse> => {
  return apiFetch<ProjectMemberDetailResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: workspaceHeaders(workspaceId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const removeProjectMemberRequest = async (
  projectId: string,
  userId: string,
  workspaceId?: string | null
): Promise<RemoveProjectMemberResponse> => {
  return apiFetch<RemoveProjectMemberResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'DELETE',
      headers: workspaceHeaders(workspaceId),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

const bugScopeHeaders = (
  workspaceId?: string | null,
  projectId?: string | null
): Record<string, string> => {
  const headers: Record<string, string> = {};
  if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
  if (projectId) headers['X-Project-Id'] = projectId;
  return headers;
};

export const fetchProjectBugsRequest = async (
  projectId: string,
  workspaceId?: string | null,
  params: ListBugsParams = {},
  signal?: AbortSignal
): Promise<BugsListResponse> => {
  const searchParams = new URLSearchParams();
  if (params.page) searchParams.set('page', String(params.page));
  if (params.limit) searchParams.set('limit', String(params.limit));
  if (params.status) searchParams.set('status', params.status);
  if (params.severity) searchParams.set('severity', params.severity);
  if (params.priority) searchParams.set('priority', params.priority);
  if (params.search) searchParams.set('search', params.search);
  if (params.assigneeId) searchParams.set('assigneeId', params.assigneeId);

  const qs = searchParams.toString();
  const url = `/api/projects/${encodeURIComponent(projectId)}/bugs${qs ? `?${qs}` : ''}`;

  return apiFetch<BugsListResponse>(url, {
    method: 'GET',
    headers: workspaceHeaders(workspaceId),
    requiresAuth: true,
    allowRefreshRetry: true,
    signal,
  });
};

export const createBugRequest = async (
  projectId: string,
  payload: CreateBugPayload,
  workspaceId?: string | null
): Promise<BugDetailResponse> => {
  return apiFetch<BugDetailResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/bugs`,
    {
      method: 'POST',
      headers: workspaceHeaders(workspaceId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const searchSimilarProjectBugsRequest = async (
  projectId: string,
  payload: BugSimilaritySearchPayload,
  workspaceId?: string | null
): Promise<BugSimilaritySearchResponse> => {
  const data = await apiFetch<BugSimilaritySearchResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/bugs/similarity`,
    {
      method: 'POST',
      headers: workspaceHeaders(workspaceId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );

  if (
    !data ||
    data.status !== 'success' ||
    !Array.isArray(data.matches) ||
    typeof data.evaluatedCandidates !== 'number'
  ) {
    throw new ApiError(
      'Received an invalid response from similarity analysis.',
      502
    );
  }

  const validMatches = data.matches
    .filter(
      (item) =>
        item &&
        typeof item.bugId === 'string' &&
        typeof item.issueKey === 'string' &&
        typeof item.title === 'string' &&
        typeof item.score === 'number' &&
        Number.isFinite(item.score)
    )
    .sort((a, b) => b.score - a.score);

  return {
    status: 'success',
    matches: validMatches,
    evaluatedCandidates: data.evaluatedCandidates,
    totalMatches: validMatches.length,
  };
};

export const classifyProjectBugRequest = async (
  projectId: string,
  payload: BugClassificationPayload,
  workspaceId?: string | null
): Promise<BugClassificationResponse> => {
  const data = await apiFetch<BugClassificationResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/bugs/classification`,
    {
      method: 'POST',
      headers: workspaceHeaders(workspaceId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );

  const clf = data?.classification;
  const hasConsistentStatus =
    clf &&
    ((clf.status === 'uncertain' &&
      clf.isUncertain === true &&
      clf.predictedCategory === null) ||
      (clf.status === 'classified' &&
        clf.isUncertain === false &&
        typeof clf.predictedCategory === 'string' &&
        clf.predictedCategory.length > 0));

  if (
    !data ||
    data.status !== 'success' ||
    !hasConsistentStatus ||
    typeof clf.confidence !== 'number' ||
    !Number.isFinite(clf.confidence) ||
    !Array.isArray(clf.predictions)
  ) {
    throw new ApiError(
      'Received an invalid response from bug classification service.',
      502
    );
  }

  const validPredictions = clf.predictions
    .filter(
      (item) =>
        item &&
        typeof item.category === 'string' &&
        item.category.length > 0 &&
        typeof item.confidence === 'number' &&
        Number.isFinite(item.confidence)
    )
    .sort((a, b) => b.confidence - a.confidence);

  return {
    status: 'success',
    classification: {
      status: clf.status,
      predictedCategory: clf.predictedCategory,
      topCandidateCategory: clf.topCandidateCategory ?? null,
      confidence: clf.confidence,
      isUncertain: clf.isUncertain,
      uncertaintyReason: clf.uncertaintyReason ?? null,
      predictions: validPredictions,
      trainedOnSyntheticData: Boolean(clf.trainedOnSyntheticData ?? true),
    },
  };
};

export const fetchBugDetailRequest = async (
  bugId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugDetailResponse> => {
  return apiFetch<BugDetailResponse>(`/api/bugs/${encodeURIComponent(bugId)}`, {
    method: 'GET',
    headers: bugScopeHeaders(workspaceId, projectId),
    requiresAuth: true,
    allowRefreshRetry: true,
  });
};

export const updateBugRequest = async (
  bugId: string,
  payload: UpdateBugPayload,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugDetailResponse> => {
  return apiFetch<BugDetailResponse>(`/api/bugs/${encodeURIComponent(bugId)}`, {
    method: 'PATCH',
    headers: bugScopeHeaders(workspaceId, projectId),
    body: JSON.stringify(payload),
    requiresAuth: true,
    requiresCsrf: true,
    allowRefreshRetry: true,
  });
};

export const assignBugRequest = async (
  bugId: string,
  assigneeId: string | null,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugDetailResponse> => {
  return apiFetch<BugDetailResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/assignee`,
    {
      method: 'PATCH',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify({ assigneeId }),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const updateBugStatusRequest = async (
  bugId: string,
  status: BugStatus,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugDetailResponse> => {
  return apiFetch<BugDetailResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/status`,
    {
      method: 'PATCH',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify({ status }),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const createReproStepRequest = async (
  bugId: string,
  payload: CreateReproStepPayload,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<ReproStepsResponse> => {
  return apiFetch<ReproStepsResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/reproduction-steps`,
    {
      method: 'POST',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const updateReproStepRequest = async (
  bugId: string,
  stepId: string,
  payload: UpdateReproStepPayload,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<ReproStepsResponse> => {
  return apiFetch<ReproStepsResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/reproduction-steps/${encodeURIComponent(stepId)}`,
    {
      method: 'PATCH',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const reorderReproStepsRequest = async (
  bugId: string,
  stepIds: string[],
  workspaceId?: string | null,
  projectId?: string | null
): Promise<ReproStepsResponse> => {
  return apiFetch<ReproStepsResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/reproduction-steps/reorder`,
    {
      method: 'PUT',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify({ stepIds }),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const deleteReproStepRequest = async (
  bugId: string,
  stepId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<ReproStepsResponse> => {
  return apiFetch<ReproStepsResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/reproduction-steps/${encodeURIComponent(stepId)}`,
    {
      method: 'DELETE',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const inviteWorkspaceMemberRequest = async (
  workspaceId: string,
  payload: CreateWorkspaceInvitationPayload
): Promise<CreateWorkspaceInvitationResponse> => {
  return apiFetch<CreateWorkspaceInvitationResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchWorkspaceInvitationsRequest = async (
  workspaceId: string
): Promise<WorkspaceInvitationsListResponse> => {
  return apiFetch<WorkspaceInvitationsListResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
    {
      method: 'GET',
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const revokeWorkspaceInvitationRequest = async (
  workspaceId: string,
  invitationId: string
): Promise<RevokeWorkspaceInvitationResponse> => {
  return apiFetch<RevokeWorkspaceInvitationResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
    {
      method: 'DELETE',
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const acceptWorkspaceInvitationRequest = async (
  token: string
): Promise<AcceptWorkspaceInvitationResponse> => {
  return apiFetch<AcceptWorkspaceInvitationResponse>(
    '/api/workspace-invitations/accept',
    {
      method: 'POST',
      body: JSON.stringify({ token }),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const updateWorkspaceMemberRoleRequest = async (
  workspaceId: string,
  userId: string,
  role: WorkspaceRole
): Promise<WorkspaceMemberMutationResponse> => {
  return apiFetch<WorkspaceMemberMutationResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ role }),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const removeWorkspaceMemberRequest = async (
  workspaceId: string,
  userId: string
): Promise<RemoveWorkspaceMemberResponse> => {
  return apiFetch<RemoveWorkspaceMemberResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'DELETE',
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const softDeleteBugRequest = async (
  bugId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<SoftDeleteBugResponse> => {
  return apiFetch<SoftDeleteBugResponse>(`/api/bugs/${encodeURIComponent(bugId)}`, {
    method: 'DELETE',
    headers: bugScopeHeaders(workspaceId, projectId),
    requiresAuth: true,
    requiresCsrf: true,
    allowRefreshRetry: true,
  });
};

export const fetchBugCommentsRequest = async (
  bugId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugCommentsResponse> => {
  return apiFetch<BugCommentsResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/comments`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const createBugCommentRequest = async (
  bugId: string,
  body: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugCommentDetailResponse> => {
  return apiFetch<BugCommentDetailResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/comments`,
    {
      method: 'POST',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify({ body }),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const updateBugCommentRequest = async (
  bugId: string,
  commentId: string,
  body: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugCommentDetailResponse> => {
  return apiFetch<BugCommentDetailResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'PATCH',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify({ body }),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const deleteBugCommentRequest = async (
  bugId: string,
  commentId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<{ status: 'success'; deletedCommentId: string; message: string }> => {
  return apiFetch<{ status: 'success'; deletedCommentId: string; message: string }>(
    `/api/bugs/${encodeURIComponent(bugId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'DELETE',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchBugAttachmentsRequest = async (
  bugId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugAttachmentsResponse> => {
  return apiFetch<BugAttachmentsResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/attachments`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const uploadBugAttachmentRequest = async (
  bugId: string,
  file: File,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugAttachmentDetailResponse> => {
  const formData = new FormData();
  formData.append('file', file);

  return apiFetch<BugAttachmentDetailResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/attachments`,
    {
      method: 'POST',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: formData,
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchBugAttachmentBlobRequest = async (
  bugId: string,
  attachmentId: string,
  inline: boolean,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<Blob> => {
  const qs = inline ? '?inline=1' : '';
  return apiFetchBlob(
    `/api/bugs/${encodeURIComponent(bugId)}/attachments/${encodeURIComponent(attachmentId)}${qs}`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const deleteBugAttachmentRequest = async (
  bugId: string,
  attachmentId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<{ status: 'success'; deletedAttachmentId: string; message: string }> => {
  return apiFetch<{ status: 'success'; deletedAttachmentId: string; message: string }>(
    `/api/bugs/${encodeURIComponent(bugId)}/attachments/${encodeURIComponent(attachmentId)}`,
    {
      method: 'DELETE',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchBugChecklistRequest = async (
  bugId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugChecklistResponse> => {
  return apiFetch<BugChecklistResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/checklist`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const createChecklistItemRequest = async (
  bugId: string,
  title: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugChecklistResponse> => {
  return apiFetch<BugChecklistResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/checklist`,
    {
      method: 'POST',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify({ title }),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const updateChecklistItemRequest = async (
  bugId: string,
  itemId: string,
  payload: { title?: string; isCompleted?: boolean },
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugChecklistResponse> => {
  return apiFetch<BugChecklistResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/checklist/${encodeURIComponent(itemId)}`,
    {
      method: 'PATCH',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const deleteChecklistItemRequest = async (
  bugId: string,
  itemId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugChecklistResponse> => {
  return apiFetch<BugChecklistResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/checklist/${encodeURIComponent(itemId)}`,
    {
      method: 'DELETE',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchBugActivityRequest = async (
  bugId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugActivityResponse> => {
  return apiFetch<BugActivityResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/activity`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchBugRoomRequest = async (
  bugId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<BugRoomLookupResponse> => {
  return apiFetch<BugRoomLookupResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/room`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const createBugRoomRequest = async (
  bugId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<RoomDetailResponse> => {
  return apiFetch<RoomDetailResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/room`,
    {
      method: 'POST',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchRoomDetailRequest = async (
  roomId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<RoomDetailResponse> => {
  return apiFetch<RoomDetailResponse>(
    `/api/rooms/${encodeURIComponent(roomId)}`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const closeRoomRequest = async (
  roomId: string,
  workspaceId?: string | null,
  projectId?: string | null
): Promise<CloseRoomResponse> => {
  return apiFetch<CloseRoomResponse>(
    `/api/rooms/${encodeURIComponent(roomId)}/close`,
    {
      method: 'POST',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
    }
  );
};

export const fetchRoomMessagesRequest = async (
  roomId: string,
  params: { limit?: number; before?: string | null; after?: string | null } = {},
  workspaceId?: string | null,
  projectId?: string | null
): Promise<RoomMessagesResponse> => {
  const search = new URLSearchParams();
  if (params.limit) {
    search.set('limit', String(params.limit));
  }
  if (params.before) {
    search.set('before', params.before);
  }
  if (params.after) {
    search.set('after', params.after);
  }
  const qs = search.toString();
  const suffix = qs ? `?${qs}` : '';

  return apiFetch<RoomMessagesResponse>(
    `/api/rooms/${encodeURIComponent(roomId)}/messages${suffix}`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};

export const runBugReproductionRequest = async (
  bugId: string,
  payload: BugReproductionRunPayload,
  workspaceId?: string | null,
  projectId?: string | null,
  signal?: AbortSignal
): Promise<BugReproductionRunResponse> => {
  return apiFetch<BugReproductionRunResponse>(
    `/api/bugs/${encodeURIComponent(bugId)}/reproduction-runs`,
    {
      method: 'POST',
      headers: bugScopeHeaders(workspaceId, projectId),
      body: JSON.stringify(payload),
      requiresAuth: true,
      requiresCsrf: true,
      allowRefreshRetry: true,
      signal,
    }
  );
};

export const fetchWorkspaceAnalyticsRequest = async (
  workspaceId: string,
  params: { range?: AnalyticsRange; projectId?: string } = {},
  signal?: AbortSignal
): Promise<StreamAnalyticsResponse> => {
  const search = new URLSearchParams();
  if (params.range) search.set('range', params.range);
  if (params.projectId) search.set('projectId', params.projectId);
  const qs = search.toString();
  const suffix = qs ? `?${qs}` : '';

  return apiFetch<StreamAnalyticsResponse>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/analytics${suffix}`,
    {
      method: 'GET',
      requiresAuth: true,
      allowRefreshRetry: true,
      signal,
    }
  );
};

export const fetchProjectAnalyticsRequest = async (
  projectId: string,
  workspaceId?: string | null,
  params: { range?: AnalyticsRange } = {},
  signal?: AbortSignal
): Promise<StreamAnalyticsResponse> => {
  const search = new URLSearchParams();
  if (params.range) search.set('range', params.range);
  const qs = search.toString();
  const suffix = qs ? `?${qs}` : '';

  return apiFetch<StreamAnalyticsResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/analytics${suffix}`,
    {
      method: 'GET',
      headers: workspaceHeaders(workspaceId),
      requiresAuth: true,
      allowRefreshRetry: true,
      signal,
    }
  );
};

export const fetchRoomHistoryRequest = async (
  roomId: string,
  params: { limit?: number; before?: string | null; after?: string | null } = {},
  workspaceId?: string | null,
  projectId?: string | null
): Promise<RoomHistoryResponse> => {
  const search = new URLSearchParams();
  if (params.limit) {
    search.set('limit', String(params.limit));
  }
  if (params.before) {
    search.set('before', params.before);
  }
  if (params.after) {
    search.set('after', params.after);
  }
  const qs = search.toString();
  const suffix = qs ? `?${qs}` : '';

  return apiFetch<RoomHistoryResponse>(
    `/api/rooms/${encodeURIComponent(roomId)}/history${suffix}`,
    {
      method: 'GET',
      headers: bugScopeHeaders(workspaceId, projectId),
      requiresAuth: true,
      allowRefreshRetry: true,
    }
  );
};
