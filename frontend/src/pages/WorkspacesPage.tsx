import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  FolderKanban,
  Globe,
  Layers,
  Plus,
  Settings,
  Users,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { Input } from '../components/ui/Input';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../services/api';

const ROLE_TONE = {
  owner: 'violet',
  admin: 'blue',
  member: 'cyan',
  viewer: 'neutral',
} as const;

export const WorkspacesPage: React.FC = () => {
  const {
    workspaces,
    activeWorkspaceId,
    selectWorkspace,
    createWorkspace,
    refreshWorkspaces,
  } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [showCreateForm, setShowCreateForm] = useState(
    searchParams.get('create') === '1'
  );
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  // Form state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [region, setRegion] = useState('us-east-1');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (searchParams.get('create') === '1') {
      setShowCreateForm(true);
    }
  }, [searchParams]);

  const handleRefresh = async () => {
    setLoadingList(true);
    setListError(null);
    try {
      await refreshWorkspaces();
    } catch (error) {
      setListError(
        error instanceof ApiError ? error.message : 'Unable to load workspaces.'
      );
    } finally {
      setLoadingList(false);
    }
  };

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const trimmedName = name.trim();
    if (trimmedName.length < 2 || !/[a-zA-Z0-9]/.test(trimmedName)) {
      setFieldErrors({ name: 'Workspace name must be at least 2 characters.' });
      setFormError('Please provide a valid workspace name.');
      return;
    }

    setSubmitting(true);
    try {
      await createWorkspace({
        name: trimmedName,
        description: description.trim() || undefined,
        organizationName: organizationName.trim() || undefined,
        region: region.trim() || 'us-east-1',
      });
      setName('');
      setDescription('');
      setOrganizationName('');
      setRegion('us-east-1');
      setShowCreateForm(false);
      if (searchParams.has('create')) {
        setSearchParams({}, { replace: true });
      }
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
        if (error.errors) {
          const mapped: Record<string, string> = {};
          for (const detail of error.errors) {
            mapped[detail.field] = detail.message;
          }
          setFieldErrors(mapped);
        }
      } else {
        setFormError('Failed to create workspace. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#8B5CF6]">
              <Layers className="h-4 w-4" />
            </span>
            <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Workspaces</h1>
          </div>
          <p className="mt-1.5 text-sm text-[#A1AFC4]">
            Create, switch, and manage isolated engineering workspaces across your account.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={loadingList}
            onClick={() => void handleRefresh()}
          >
            {loadingList ? 'Refreshing...' : 'Refresh'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setShowCreateForm((prev) => !prev)}
          >
            <Plus className="h-3.5 w-3.5" />
            {showCreateForm ? 'Close form' : 'New workspace'}
          </Button>
        </div>
      </div>

      {listError && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-xs text-[#F87171]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{listError}</span>
        </div>
      )}

      {/* Workspace Creation Card */}
      {showCreateForm && (
        <GlassCard variant="elevated" padding="lg">
          <h2 className="text-base font-semibold text-[#F8FAFC]">Create a new workspace</h2>
          <p className="mt-1 text-xs text-[#A1AFC4]">
            You will automatically be assigned as the workspace owner.
          </p>

          <form onSubmit={handleCreateSubmit} className="mt-5 space-y-4" noValidate>
            {formError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label
                  htmlFor="ws-create-name"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Workspace name
                </label>
                <Input
                  id="ws-create-name"
                  surface="solid"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Core Platform Engineering"
                />
                {fieldErrors.name && (
                  <p className="mt-1 text-xs text-[#F87171]">{fieldErrors.name}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="ws-create-org"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Organization <span className="text-[#718096]">(optional)</span>
                </label>
                <Input
                  id="ws-create-org"
                  surface="solid"
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                  placeholder="DebugBridge Inc."
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="md:col-span-2">
                <label
                  htmlFor="ws-create-desc"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Description <span className="text-[#718096]">(optional)</span>
                </label>
                <Input
                  id="ws-create-desc"
                  surface="solid"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Bug tracking and release triage for core backend services."
                />
                {fieldErrors.description && (
                  <p className="mt-1 text-xs text-[#F87171]">{fieldErrors.description}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="ws-create-region"
                  className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
                >
                  Region
                </label>
                <Input
                  id="ws-create-region"
                  surface="solid"
                  icon={Globe}
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  placeholder="us-east-1"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShowCreateForm(false);
                  if (searchParams.has('create')) {
                    setSearchParams({}, { replace: true });
                  }
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={submitting}>
                {submitting ? 'Creating...' : 'Create workspace'}
                {!submitting && <ArrowRight className="h-3.5 w-3.5" />}
              </Button>
            </div>
          </form>
        </GlassCard>
      )}

      {/* Empty Workspace List */}
      {workspaces.length === 0 ? (
        <GlassCard variant="glass" padding="lg" className="text-center py-12">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#8B5CF6]">
            <Layers className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-[#F8FAFC]">
            You do not belong to any active workspaces yet
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
            Create your first workspace to organize engineering projects, team members, and
            bug reports.
          </p>
          {!showCreateForm && (
            <Button
              variant="primary"
              size="md"
              onClick={() => setShowCreateForm(true)}
              className="mt-5"
            >
              <Plus className="h-4 w-4" />
              Create your first workspace
            </Button>
          )}
        </GlassCard>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {workspaces.map((ws) => {
            const isActive = ws.id === activeWorkspaceId;
            return (
              <GlassCard
                key={ws.id}
                variant={isActive ? 'elevated' : 'glass'}
                interactive
                padding="lg"
                className={isActive ? 'border-[#8B5CF6]/45' : ''}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-semibold text-[#F8FAFC]">
                        {ws.name}
                      </h2>
                      <Badge tone={ROLE_TONE[ws.role]}>{ws.role}</Badge>
                      {isActive && (
                        <Badge tone="success" dot>
                          Active
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-xs text-[#718096]">
                      {ws.slug} · {ws.region}
                    </p>
                  </div>
                </div>

                <p className="mt-3 text-sm text-[#A1AFC4] line-clamp-2">
                  {ws.description || 'No description provided for this workspace.'}
                </p>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.10] pt-4">
                  <div className="flex items-center gap-4 text-xs text-[#A1AFC4] tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5 text-[#22D3EE]" />
                      {ws.memberCount ?? 1} member{(ws.memberCount ?? 1) === 1 ? '' : 's'}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <FolderKanban className="h-3.5 w-3.5 text-[#8B5CF6]" />
                      {ws.projectCount ?? 0} project{(ws.projectCount ?? 0) === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {!isActive ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => selectWorkspace(ws.id)}
                      >
                        Switch
                      </Button>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 text-xs font-medium text-[#34D399]">
                        <Check className="h-3.5 w-3.5" />
                        Selected
                      </span>
                    )}

                    <Link
                      to="/settings"
                      onClick={() => selectWorkspace(ws.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.06] px-2.5 py-1.5 text-xs font-medium text-[#F8FAFC] hover:bg-white/[0.1] transition-colors"
                    >
                      <Settings className="h-3.5 w-3.5 text-[#A1AFC4]" />
                      Settings
                    </Link>
                  </div>
                </div>
              </GlassCard>
            );
          })}
        </div>
      )}
    </div>
  );
};
