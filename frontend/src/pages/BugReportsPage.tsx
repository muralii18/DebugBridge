import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bug,
  CheckCircle2,
  FolderKanban,
  Layers,
  ListChecks,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  LiveBugPriorityBadge,
  LiveBugSeverityBadge,
  LiveBugStatusBadge,
} from '../components/BugBadges';
import { BugClassificationPanel } from '../components/bug/BugClassificationPanel';
import { SimilarBugsPanel } from '../components/bug/SimilarBugsPanel';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { Input } from '../components/ui/Input';
import { useAuth } from '../context/AuthContext';
import { useBugClassification } from '../hooks/useBugClassification';
import {
  ApiError,
  createBugRequest,
  fetchProjectBugsRequest,
  fetchWorkspaceProjectsRequest,
  searchSimilarProjectBugsRequest,
} from '../services/api';
import {
  BugPagination,
  BugPriority,
  BugSeverity,
  BugSimilaritySearchResponse,
  BugStatus,
  BugSummary,
  InitialReproStepInput,
} from '../types/bug';
import { ProjectSummary } from '../types/project';

interface DraftReproStep {
  localId: string;
  instruction: string;
  expectedResult: string;
  actualResult: string;
}

const makeDraftStep = (): DraftReproStep => ({
  localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  instruction: '',
  expectedResult: '',
  actualResult: '',
});

export const BugReportsPage: React.FC = () => {
  const location = useLocation();
  const locationState = location.state as { notice?: string } | null;
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeWorkspace } = useAuth();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    searchParams.get('projectId') ?? ''
  );

  const urlSearchQuery = searchParams.get('q') ?? '';
  const lastSyncedUrlQueryRef = useRef<string>(urlSearchQuery);

  // Filters & list state
  const [searchQuery, setSearchQuery] = useState(urlSearchQuery);
  const bugsRequestIdRef = useRef(0);
  const bugsAbortControllerRef = useRef<AbortController | null>(null);
  const [statusFilter, setStatusFilter] = useState<BugStatus | 'all'>('all');
  const [severityFilter, setSeverityFilter] = useState<BugSeverity | 'all'>('all');
  const [priorityFilter, setPriorityFilter] = useState<BugPriority | 'all'>('all');
  const [page, setPage] = useState(1);

  const [bugs, setBugs] = useState<BugSummary[]>([]);
  const [pagination, setPagination] = useState<BugPagination>({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
  });
  const [loadingBugs, setLoadingBugs] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(
    locationState?.notice ?? null
  );

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState<BugSeverity>('medium');
  const [priority, setPriority] = useState<BugPriority>('medium');
  const [expectedResult, setExpectedResult] = useState('');
  const [actualResult, setActualResult] = useState('');
  const [environment, setEnvironment] = useState('');
  const [moduleName, setModuleName] = useState('');
  const [draftSteps, setDraftSteps] = useState<DraftReproStep[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Similarity check state
  const [searchingSimilar, setSearchingSimilar] = useState(false);
  const [similarityResult, setSimilarityResult] =
    useState<BugSimilaritySearchResponse | null>(null);
  const [similarityError, setSimilarityError] = useState<string | null>(null);
  const similarityRequestIdRef = useRef(0);

  const clearSimilarityState = useCallback(() => {
    similarityRequestIdRef.current += 1;
    setSearchingSimilar(false);
    setSimilarityResult(null);
    setSimilarityError(null);
  }, []);

  const {
    loading: classifyingBug,
    result: classificationResult,
    error: classificationError,
    clearClassification,
    requestClassification,
  } = useBugClassification();

  const urlProjectId = searchParams.get('projectId');
  const urlProjectIdRef = useRef<string | null>(urlProjectId);
  urlProjectIdRef.current = urlProjectId;

  const loadWorkspaceProjects = useCallback(async () => {
    if (!activeWorkspace) {
      setProjects([]);
      setSelectedProjectId('');
      return;
    }

    setLoadingProjects(true);
    setListError(null);
    try {
      const res = await fetchWorkspaceProjectsRequest(activeWorkspace.id);
      setProjects(res.projects);

      const preferredProjectId = urlProjectIdRef.current;
      setSelectedProjectId((current) => {
        if (preferredProjectId && res.projects.some((p) => p.id === preferredProjectId)) {
          return preferredProjectId;
        }
        if (current && res.projects.some((p) => p.id === current)) {
          return current;
        }
        return res.projects[0]?.id ?? '';
      });
    } catch (error) {
      setListError(
        error instanceof ApiError ? error.message : 'Unable to load workspace projects.'
      );
      setProjects([]);
    } finally {
      setLoadingProjects(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    setShowCreateForm(false);
    clearSimilarityState();
    clearClassification();
    setPage(1);
    void loadWorkspaceProjects();
  }, [clearClassification, clearSimilarityState, loadWorkspaceProjects]);

  useEffect(() => {
    if (urlProjectId && projects.some((p) => p.id === urlProjectId)) {
      setSelectedProjectId((current) =>
        current === urlProjectId ? current : urlProjectId
      );
    }
  }, [urlProjectId, projects]);

  useEffect(() => {
    setBannerMessage(locationState?.notice ?? null);
  }, [activeWorkspace?.id, locationState?.notice]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );

  const canCreateBug =
    selectedProject !== null && selectedProject.effectiveRole !== 'viewer';

  const canSearchSimilar =
    Boolean(activeWorkspace && selectedProjectId) &&
    description.trim().length >= 3 &&
    !searchingSimilar;

  const canSuggestCategory =
    Boolean(activeWorkspace && selectedProjectId) &&
    title.trim().length > 0 &&
    description.trim().length > 0 &&
    !classifyingBug;

  const handleSuggestBugCategory = () =>
    requestClassification({
      projectId: selectedProjectId,
      workspaceId: activeWorkspace?.id,
      title,
      description,
      expectedResult,
      actualResult,
      topK: 3,
    });

  const handleFindSimilarBugs = async () => {
    if (!activeWorkspace || !selectedProjectId || searchingSimilar) {
      return;
    }
    const trimmedDescription = description.trim();
    if (trimmedDescription.length < 3) {
      return;
    }

    const requestId = similarityRequestIdRef.current + 1;
    similarityRequestIdRef.current = requestId;
    setSearchingSimilar(true);
    setSimilarityError(null);

    try {
      const res = await searchSimilarProjectBugsRequest(
        selectedProjectId,
        {
          title: title.trim() || undefined,
          description: trimmedDescription,
          expectedResult: expectedResult.trim() || undefined,
          actualResult: actualResult.trim() || undefined,
          moduleName: moduleName.trim() || undefined,
          topK: 5,
          minSimilarity: 0.15,
        },
        activeWorkspace.id
      );

      if (similarityRequestIdRef.current !== requestId) {
        return;
      }
      setSimilarityResult(res);
    } catch (error) {
      if (similarityRequestIdRef.current !== requestId) {
        return;
      }

      setSimilarityResult(null);
      if (error instanceof ApiError) {
        if (error.statusCode === 401) {
          setSimilarityError(
            'Your session expired. Sign in again to run similarity checks.'
          );
        } else if (error.statusCode === 502 || error.statusCode === 503 || error.statusCode === 504) {
          setSimilarityError(
            'Duplicate bug suggestions are temporarily unavailable.'
          );
        } else {
          setSimilarityError(error.message);
        }
      } else {
        setSimilarityError('Unable to check for similar bugs right now.');
      }
    } finally {
      if (similarityRequestIdRef.current === requestId) {
        setSearchingSimilar(false);
      }
    }
  };

  useEffect(() => {
    if (urlSearchQuery !== lastSyncedUrlQueryRef.current) {
      lastSyncedUrlQueryRef.current = urlSearchQuery;
      setSearchQuery(urlSearchQuery);
      setPage(1);
    }
  }, [urlSearchQuery]);

  const loadBugs = useCallback(async () => {
    bugsAbortControllerRef.current?.abort();
    const requestId = bugsRequestIdRef.current + 1;
    bugsRequestIdRef.current = requestId;

    if (!activeWorkspace || !selectedProjectId) {
      setBugs([]);
      setPagination({ page: 1, limit: 20, total: 0, totalPages: 1 });
      setLoadingBugs(false);
      setListError(null);
      return;
    }

    const controller = new AbortController();
    bugsAbortControllerRef.current = controller;

    setLoadingBugs(true);
    setListError(null);
    try {
      const res = await fetchProjectBugsRequest(
        selectedProjectId,
        activeWorkspace.id,
        {
          page,
          limit: 20,
          status: statusFilter === 'all' ? undefined : statusFilter,
          severity: severityFilter === 'all' ? undefined : severityFilter,
          priority: priorityFilter === 'all' ? undefined : priorityFilter,
          search: searchQuery.trim() || undefined,
        },
        controller.signal
      );
      if (bugsRequestIdRef.current !== requestId || controller.signal.aborted) {
        return;
      }
      setBugs(res.bugs);
      setPagination(res.pagination);
    } catch (error) {
      if (
        (error instanceof DOMException && error.name === 'AbortError') ||
        bugsRequestIdRef.current !== requestId ||
        controller.signal.aborted
      ) {
        return;
      }
      setListError(
        error instanceof ApiError ? error.message : 'Unable to load bug reports.'
      );
      setBugs([]);
    } finally {
      if (bugsRequestIdRef.current === requestId && !controller.signal.aborted) {
        setLoadingBugs(false);
      }
    }
  }, [
    activeWorkspace,
    selectedProjectId,
    page,
    statusFilter,
    severityFilter,
    priorityFilter,
    searchQuery,
  ]);

  useEffect(() => {
    void loadBugs();
    return () => {
      bugsAbortControllerRef.current?.abort();
      bugsRequestIdRef.current += 1;
    };
  }, [loadBugs]);

  const handleProjectChange = (nextProjectId: string) => {
    setSelectedProjectId(nextProjectId);
    setPage(1);
    setShowCreateForm(false);
    clearSimilarityState();
    clearClassification();
    setBannerMessage(null);

    const nextParams = new URLSearchParams(searchParams);
    if (nextProjectId) {
      nextParams.set('projectId', nextProjectId);
    } else {
      nextParams.delete('projectId');
    }
    setSearchParams(nextParams, { replace: true });
  };

  const resetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setSeverityFilter('all');
    setPriorityFilter('all');
    setPage(1);
    if (searchParams.has('q')) {
      lastSyncedUrlQueryRef.current = '';
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('q');
      setSearchParams(nextParams, { replace: true });
    }
  };

  const handleCreateBug = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace || !selectedProjectId || !canCreateBug) return;

    setFormError(null);
    const trimmedTitle = title.trim();
    if (trimmedTitle.length < 3) {
      setFormError('Bug title must be at least 3 characters long.');
      return;
    }

    const sanitizedSteps: InitialReproStepInput[] = [];
    for (const draft of draftSteps) {
      const instruction = draft.instruction.trim();
      if (!instruction) {
        setFormError(
          'Each reproduction step must include an instruction, or remove blank steps.'
        );
        return;
      }
      sanitizedSteps.push({
        instruction,
        expectedResult: draft.expectedResult.trim() || undefined,
        actualResult: draft.actualResult.trim() || undefined,
      });
    }

    setSubmitting(true);
    try {
      const res = await createBugRequest(
        selectedProjectId,
        {
          title: trimmedTitle,
          description: description.trim() || undefined,
          severity,
          priority,
          expectedResult: expectedResult.trim() || undefined,
          actualResult: actualResult.trim() || undefined,
          environment: environment.trim() || undefined,
          moduleName: moduleName.trim() || undefined,
          reproductionSteps: sanitizedSteps,
        },
        activeWorkspace.id
      );

      setTitle('');
      setDescription('');
      setSeverity('medium');
      setPriority('medium');
      setExpectedResult('');
      setActualResult('');
      setEnvironment('');
      setModuleName('');
      setDraftSteps([]);
      clearSimilarityState();
      clearClassification();
      setShowCreateForm(false);
      setPage(1);
      setBannerMessage(`Created bug ${res.bug.issueKey}: "${res.bug.title}".`);
      await loadBugs();
    } catch (error) {
      setFormError(
        error instanceof ApiError ? error.message : 'Unable to create bug report.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (!activeWorkspace) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#8B5CF6]">
            <Bug className="h-4 w-4" />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">
            Bug Reports
          </h1>
        </div>
        <GlassCard variant="glass" padding="lg">
          <div className="py-6 text-center">
            <Layers className="mx-auto h-10 w-10 text-[#8B5CF6]" />
            <h2 className="mt-3 text-base font-semibold text-[#F8FAFC]">
              No active workspace selected
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
              Select or create a workspace first to view project bug queues and file bug reports.
            </p>
            <div className="mt-5">
              <Link to="/workspaces?create=1">
                <Button variant="primary" size="md">
                  <Plus className="h-4 w-4" />
                  Create Workspace
                </Button>
              </Link>
            </div>
          </div>
        </GlassCard>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#8B5CF6]">
              <Bug className="h-4 w-4" />
            </span>
            <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">
              Bug Reports
            </h1>
            <Badge tone="blue">{activeWorkspace.name}</Badge>
            {selectedProject && (
              <Badge tone="violet">
                {selectedProject.issuePrefix} · {selectedProject.name}
              </Badge>
            )}
          </div>
          <p className="mt-1.5 text-sm text-[#A1AFC4]">
            Track defects, severity, priority, reproduction steps, and assignments scoped per
            project.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {projects.length > 0 && (
            <select
              aria-label="Select project for bug reports"
              value={selectedProjectId}
              onChange={(e) => handleProjectChange(e.target.value)}
              className="rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
            >
              {projects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  [{proj.issuePrefix}] {proj.name}
                </option>
              ))}
            </select>
          )}

          <Button
            variant="secondary"
            size="md"
            onClick={() => void loadBugs()}
            disabled={loadingBugs || !selectedProjectId}
          >
            <RefreshCw className={`h-4 w-4 ${loadingBugs ? 'animate-spin' : ''}`} />
            Refresh
          </Button>

          {selectedProject &&
            (canCreateBug ? (
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  setBannerMessage(null);
                  setFormError(null);
                  setShowCreateForm((prev) => {
                    if (prev) {
                      clearSimilarityState();
                      clearClassification();
                    }
                    return !prev;
                  });
                }}
              >
                <Plus className="h-4 w-4" />
                {showCreateForm ? 'Close Form' : 'Report Bug'}
              </Button>
            ) : (
              <Badge tone="neutral">Role: viewer (read-only)</Badge>
            ))}
        </div>
      </div>

      {bannerMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-4 py-3 text-sm text-[#34D399]"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {bannerMessage}
          </span>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="text-xs font-medium text-[#34D399]/80 hover:text-[#34D399]"
          >
            Dismiss
          </button>
        </div>
      )}

      {listError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-sm text-[#F87171]"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {listError}
          </span>
          <Button variant="secondary" size="sm" onClick={() => void loadBugs()}>
            Retry
          </Button>
        </div>
      )}

      {loadingProjects ? (
        <GlassCard variant="glass" padding="lg">
          <div className="animate-pulse space-y-3">
            <div className="h-5 w-1/3 rounded bg-white/[0.08]" />
            <div className="h-24 w-full rounded bg-white/[0.05]" />
          </div>
        </GlassCard>
      ) : !selectedProject ? (
        <GlassCard variant="glass" padding="lg">
          <div className="py-8 text-center">
            <FolderKanban className="mx-auto h-10 w-10 text-[#3B82F6]" />
            <h2 className="mt-3 text-base font-semibold text-[#F8FAFC]">
              No accessible projects in {activeWorkspace.name}
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
              Create a project or ask a workspace admin to add you to an existing project before
              filing bug reports.
            </p>
            <div className="mt-5">
              <Link to="/projects">
                <Button variant="primary" size="md">
                  Go to Projects
                </Button>
              </Link>
            </div>
          </div>
        </GlassCard>
      ) : (
        <>
          {showCreateForm && canCreateBug && (
            <GlassCard variant="elevated" padding="lg">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[#F8FAFC]">
                    Report Bug in {selectedProject.name} ({selectedProject.issuePrefix})
                  </h2>
                  <p className="mt-0.5 text-xs text-[#A1AFC4]">
                    Issue key will be allocated automatically on creation (next: #
                    {selectedProject.nextIssueNumber}).
                  </p>
                </div>
              </div>

              <form onSubmit={handleCreateBug} className="mt-4 space-y-4">
                {formError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="bug-title"
                      className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Bug title *
                    </label>
                    <Input
                      id="bug-title"
                      surface="solid"
                      value={title}
                      onChange={(e) => {
                        setTitle(e.target.value);
                        clearSimilarityState();
                        clearClassification();
                      }}
                      placeholder="Checkout webhook signature check fails for UTF-8 payloads"
                      required
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="bug-severity"
                      className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Severity
                    </label>
                    <select
                      id="bug-severity"
                      value={severity}
                      onChange={(e) => setSeverity(e.target.value as BugSeverity)}
                      className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
                    >
                      <option value="critical">Critical</option>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="bug-priority"
                      className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Priority
                    </label>
                    <select
                      id="bug-priority"
                      value={priority}
                      onChange={(e) => setPriority(e.target.value as BugPriority)}
                      className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
                    >
                      <option value="urgent">Urgent</option>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="bug-env"
                      className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Environment
                    </label>
                    <Input
                      id="bug-env"
                      surface="solid"
                      value={environment}
                      onChange={(e) => setEnvironment(e.target.value)}
                      placeholder="production / Chrome 131"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="bug-module"
                      className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Module / component
                    </label>
                    <Input
                      id="bug-module"
                      surface="solid"
                      value={moduleName}
                      onChange={(e) => {
                        setModuleName(e.target.value);
                        clearSimilarityState();
                      }}
                      placeholder="payments/webhooks"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="bug-desc"
                      className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Description
                    </label>
                    <textarea
                      id="bug-desc"
                      rows={3}
                      value={description}
                      onChange={(e) => {
                        setDescription(e.target.value);
                        clearSimilarityState();
                        clearClassification();
                      }}
                      placeholder="Detailed context, logs, and conditions triggering the defect..."
                      className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3.5 py-2.5 text-sm text-[#F8FAFC] placeholder:text-[#718096] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
                    />
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-[#718096]">
                        Fill title &amp; description to check similar bugs or suggest an advisory defect category in {selectedProject.name}.
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          data-testid="suggest-bug-category-btn"
                          disabled={!canSuggestCategory}
                          onClick={() => void handleSuggestBugCategory()}
                        >
                          <Tag className="h-3.5 w-3.5 text-[#22D3EE]" />
                          {classifyingBug ? 'Classifying...' : 'Suggest Bug Category'}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          data-testid="find-similar-bugs-btn"
                          disabled={!canSearchSimilar}
                          onClick={() => void handleFindSimilarBugs()}
                        >
                          <Sparkles className="h-3.5 w-3.5 text-[#8B5CF6]" />
                          {searchingSimilar ? 'Searching...' : 'Find Similar Bugs'}
                        </Button>
                      </div>
                    </div>
                  </div>

                  <div className="sm:col-span-2 space-y-3">
                    <BugClassificationPanel
                      loading={classifyingBug}
                      result={classificationResult}
                      error={classificationError}
                      canRetry={canSuggestCategory}
                      onRetry={() => void handleSuggestBugCategory()}
                      onClear={clearClassification}
                    />
                    <SimilarBugsPanel
                      loading={searchingSimilar}
                      result={similarityResult}
                      error={similarityError}
                      canRetry={canSearchSimilar}
                      onRetry={() => void handleFindSimilarBugs()}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="bug-expected"
                      className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Expected result
                    </label>
                    <textarea
                      id="bug-expected"
                      rows={2}
                      value={expectedResult}
                      onChange={(e) => {
                        setExpectedResult(e.target.value);
                        clearSimilarityState();
                        clearClassification();
                      }}
                      placeholder="Request passes HMAC check and returns 200 OK."
                      className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3.5 py-2 text-sm text-[#F8FAFC] placeholder:text-[#718096] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="bug-actual"
                      className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Actual result
                    </label>
                    <textarea
                      id="bug-actual"
                      rows={2}
                      value={actualResult}
                      onChange={(e) => {
                        setActualResult(e.target.value);
                        clearSimilarityState();
                        clearClassification();
                      }}
                      placeholder="HMAC digest mismatch returns HTTP 401."
                      className="w-full rounded-xl border border-white/[0.12] bg-[#11182A] px-3.5 py-2 text-sm text-[#F8FAFC] placeholder:text-[#718096] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
                    />
                  </div>
                </div>

                {/* Initial Reproduction Steps Builder */}
                <div className="rounded-xl border border-white/[0.10] bg-[#11182A]/80 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ListChecks className="h-4 w-4 text-[#22D3EE]" />
                      <span className="text-xs font-semibold text-[#F8FAFC]">
                        Reproduction steps
                      </span>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setDraftSteps((prev) => [...prev, makeDraftStep()])}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add step
                    </Button>
                  </div>

                  {draftSteps.length === 0 ? (
                    <p className="mt-2 text-xs text-[#718096]">
                      No initial steps added yet. Click &ldquo;Add step&rdquo; or manage steps
                      after creation.
                    </p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      {draftSteps.map((step, index) => (
                        <div
                          key={step.localId}
                          className="rounded-lg border border-white/[0.08] bg-[#151E33]/80 p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[#C4B5FD]">
                              Step {index + 1}
                            </span>
                            <button
                              type="button"
                              aria-label={`Remove draft step ${index + 1}`}
                              onClick={() =>
                                setDraftSteps((prev) =>
                                  prev.filter((item) => item.localId !== step.localId)
                                )
                              }
                              className="inline-flex items-center gap-1 text-xs text-[#F87171]/80 hover:text-[#F87171]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remove
                            </button>
                          </div>
                          <Input
                            surface="solid"
                            aria-label={`Step ${index + 1} instruction`}
                            value={step.instruction}
                            onChange={(e) =>
                              setDraftSteps((prev) =>
                                prev.map((item) =>
                                  item.localId === step.localId
                                    ? { ...item, instruction: e.target.value }
                                    : item
                                )
                              )
                            }
                            placeholder={`Instruction for step ${index + 1}`}
                          />
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <Input
                              surface="solid"
                              aria-label={`Step ${index + 1} expected result`}
                              value={step.expectedResult}
                              onChange={(e) =>
                                setDraftSteps((prev) =>
                                  prev.map((item) =>
                                    item.localId === step.localId
                                      ? { ...item, expectedResult: e.target.value }
                                      : item
                                  )
                                )
                              }
                              placeholder="Expected (optional)"
                            />
                            <Input
                              surface="solid"
                              aria-label={`Step ${index + 1} actual result`}
                              value={step.actualResult}
                              onChange={(e) =>
                                setDraftSteps((prev) =>
                                  prev.map((item) =>
                                    item.localId === step.localId
                                      ? { ...item, actualResult: e.target.value }
                                      : item
                                  )
                                )
                              }
                              placeholder="Actual (optional)"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2.5">
                  <Button
                    variant="ghost"
                    size="md"
                    onClick={() => {
                      clearSimilarityState();
                      clearClassification();
                      setShowCreateForm(false);
                    }}
                    disabled={submitting}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="md" disabled={submitting}>
                    {submitting ? 'Submitting bug...' : 'Submit Bug Report'}
                  </Button>
                </div>
              </form>
            </GlassCard>
          )}

          {/* Filter & Search Toolbar */}
          <GlassCard variant="glass" padding="md">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="w-full lg:max-w-xs">
                <Input
                  icon={Search}
                  surface="solid"
                  aria-label="Search bug reports"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search by issue key or title..."
                />
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  aria-label="Filter bugs by status"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as BugStatus | 'all');
                    setPage(1);
                  }}
                  className="rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-1.5 text-xs text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none"
                >
                  <option value="all">Status: All</option>
                  <option value="open">Open</option>
                  <option value="in_progress">In Progress</option>
                  <option value="resolved">Resolved</option>
                  <option value="closed">Closed</option>
                </select>

                <select
                  aria-label="Filter bugs by severity"
                  value={severityFilter}
                  onChange={(e) => {
                    setSeverityFilter(e.target.value as BugSeverity | 'all');
                    setPage(1);
                  }}
                  className="rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-1.5 text-xs text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none"
                >
                  <option value="all">Severity: All</option>
                  <option value="critical">Critical</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>

                <select
                  aria-label="Filter bugs by priority"
                  value={priorityFilter}
                  onChange={(e) => {
                    setPriorityFilter(e.target.value as BugPriority | 'all');
                    setPage(1);
                  }}
                  className="rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-1.5 text-xs text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none"
                >
                  <option value="all">Priority: All</option>
                  <option value="urgent">Urgent</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>

                {(searchQuery ||
                  statusFilter !== 'all' ||
                  severityFilter !== 'all' ||
                  priorityFilter !== 'all') && (
                  <Button variant="ghost" size="sm" onClick={resetFilters}>
                    <X className="h-3.5 w-3.5" />
                    Reset
                  </Button>
                )}
              </div>
            </div>
          </GlassCard>

          {/* Opaque Dark Issue Table for High Readability */}
          <div className="overflow-hidden rounded-2xl border border-white/[0.12] bg-[#11182A] shadow-card">
            {loadingBugs && bugs.length === 0 ? (
              <div className="p-6 space-y-3 animate-pulse">
                {[1, 2, 3].map((row) => (
                  <div key={row} className="h-10 w-full rounded bg-white/[0.06]" />
                ))}
              </div>
            ) : bugs.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <Bug className="mx-auto h-10 w-10 text-[#8B5CF6]" />
                <h2 className="mt-3 text-base font-semibold text-[#F8FAFC]">
                  No bug reports found
                </h2>
                <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
                  {searchQuery ||
                  statusFilter !== 'all' ||
                  severityFilter !== 'all' ||
                  priorityFilter !== 'all'
                    ? 'No bugs in this project matched your current filters.'
                    : `No defects have been reported in ${selectedProject.name} yet.`}
                </p>
                {canCreateBug &&
                  !showCreateForm &&
                  !searchQuery &&
                  statusFilter === 'all' &&
                  severityFilter === 'all' &&
                  priorityFilter === 'all' && (
                    <div className="mt-5">
                      <Button
                        variant="primary"
                        size="md"
                        onClick={() => setShowCreateForm(true)}
                      >
                        <Plus className="h-4 w-4" />
                        Report First Bug
                      </Button>
                    </div>
                  )}
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-white/[0.08] text-left text-sm">
                    <thead className="bg-[#151E33] text-xs font-medium uppercase tracking-wider text-[#A1AFC4]">
                      <tr>
                        <th className="px-4 py-3">Issue</th>
                        <th className="px-4 py-3">Title</th>
                        <th className="px-4 py-3">Severity</th>
                        <th className="px-4 py-3">Priority</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Assignee</th>
                        <th className="px-4 py-3">Steps</th>
                        <th className="px-4 py-3 text-right">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.08]">
                      {bugs.map((bug) => (
                        <tr
                          key={bug.id}
                          className="transition-colors hover:bg-white/[0.04]"
                        >
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-[#C4B5FD]">
                            <Link to={`/bugs/${bug.id}`} className="hover:underline">
                              {bug.issueKey}
                            </Link>
                          </td>
                          <td className="max-w-md px-4 py-3">
                            <Link
                              to={`/bugs/${bug.id}`}
                              className="block truncate font-medium text-[#F8FAFC] hover:text-[#C4B5FD]"
                            >
                              {bug.title}
                            </Link>
                            {bug.environment && (
                              <span className="text-[11px] text-[#718096]">
                                {bug.environment}
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <LiveBugSeverityBadge severity={bug.severity} />
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <LiveBugPriorityBadge priority={bug.priority} />
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <LiveBugStatusBadge status={bug.status} />
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs text-[#A1AFC4]">
                            {bug.assignee ? (
                              <span className="inline-flex items-center gap-2">
                                <span
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-semibold text-[#F8FAFC]"
                                  style={{
                                    backgroundColor: bug.assignee.avatarColor ?? '#3B82F6',
                                  }}
                                >
                                  {bug.assignee.initials}
                                </span>
                                <span className="text-[#F8FAFC]">
                                  {bug.assignee.fullName}
                                </span>
                              </span>
                            ) : (
                              <span className="text-[#718096]">Unassigned</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs tabular-nums text-[#A1AFC4]">
                            {bug.reproStepCount}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right">
                            <Link
                              to={`/bugs/${bug.id}`}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#C4B5FD] hover:text-[#F8FAFC]"
                            >
                              Inspect
                              <ArrowRight className="h-3.5 w-3.5" />
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {pagination.totalPages > 1 && (
                  <div className="flex items-center justify-between border-t border-white/[0.08] bg-[#151E33]/70 px-4 py-3 text-xs text-[#A1AFC4]">
                    <span>
                      Page {pagination.page} of {pagination.totalPages} ({pagination.total}{' '}
                      total bugs)
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={pagination.page <= 1 || loadingBugs}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                      >
                        Previous
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={pagination.page >= pagination.totalPages || loadingBugs}
                        onClick={() => setPage((p) => p + 1)}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
};
