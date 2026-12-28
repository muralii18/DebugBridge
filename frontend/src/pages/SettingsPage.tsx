import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Check,
  Database,
  Layers,
  LogOut,
  Palette,
  Plus,
  RefreshCw,
  Server,
  Settings,
  ShieldOff,
} from 'lucide-react';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { Input } from '../components/ui/Input';
import { ActiveSessionsSection } from '../components/ActiveSessionsSection';
import { WorkspaceMembersPanel } from '../components/WorkspaceMembersPanel';
import { useAuth } from '../context/AuthContext';
import { UseHealthStatusResult } from '../hooks/useHealthStatus';
import {
  ApiError,
  archiveWorkspaceRequest,
  fetchWorkspaceDetailRequest,
  updateWorkspaceRequest,
} from '../services/api';
import { UserWorkspaceSummary } from '../types/auth';

export const SettingsPage: React.FC = () => {
  const { health, loading, error, refresh } = useOutletContext<UseHealthStatusResult>();
  const {
    user,
    activeWorkspace,
    refreshWorkspaces,
    logout,
    logoutAll,
  } = useAuth();
  const navigate = useNavigate();

  const [signingOut, setSigningOut] = useState(false);
  const [workspaceDetail, setWorkspaceDetail] = useState<UserWorkspaceSummary | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Edit form state
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editOrganization, setEditOrganization] = useState('');
  const [editRegion, setEditRegion] = useState('us-east-1');
  const hasEditedWorkspaceFormRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  // Archive confirmation state
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const activeWorkspaceId = activeWorkspace?.id ?? null;

  useEffect(() => {
    setSaveError(null);
    setSaveSuccess(null);
    setArchiveError(null);
    setConfirmArchive(false);
    hasEditedWorkspaceFormRef.current = false;
    if (activeWorkspace) {
      setEditName(activeWorkspace.name);
      setEditDescription(activeWorkspace.description ?? '');
      setEditOrganization(activeWorkspace.organizationName ?? '');
      setEditRegion(activeWorkspace.region);
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    let cancelled = false;

    if (!activeWorkspaceId) {
      setWorkspaceDetail(null);
      return;
    }

    const loadDetail = async () => {
      setDetailLoading(true);
      setDetailError(null);
      try {
        const res = await fetchWorkspaceDetailRequest(activeWorkspaceId);
        if (!cancelled) {
          setWorkspaceDetail(res.workspace);
          if (!hasEditedWorkspaceFormRef.current) {
            setEditName(res.workspace.name);
            setEditDescription(res.workspace.description ?? '');
            setEditOrganization(res.workspace.organizationName ?? '');
            setEditRegion(res.workspace.region);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setDetailError(
            err instanceof ApiError ? err.message : 'Unable to load workspace details.'
          );
        }
      } finally {
        if (!cancelled) {
          setDetailLoading(false);
        }
      }
    };

    void loadDetail();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId]);

  const currentWs = workspaceDetail ?? activeWorkspace;
  const canEditWorkspace = currentWs?.role === 'owner' || currentWs?.role === 'admin';
  const canArchiveWorkspace = currentWs?.role === 'owner';

  const handleSaveWorkspace = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentWs || !canEditWorkspace) {
      return;
    }

    setSaveError(null);
    setSaveSuccess(null);

    const trimmedName = editName.trim();
    if (trimmedName.length < 2 || !/[a-zA-Z0-9]/.test(trimmedName)) {
      setSaveError('Workspace name must be at least 2 characters.');
      return;
    }

    setSaving(true);
    try {
      const updated = await updateWorkspaceRequest(currentWs.id, {
        name: trimmedName,
        description: editDescription.trim() || null,
        organizationName: editOrganization.trim() || null,
        region: editRegion.trim() || 'us-east-1',
      });
      setWorkspaceDetail(updated.workspace);
      await refreshWorkspaces();
      setSaveSuccess('Workspace details updated.');
    } catch (err) {
      setSaveError(
        err instanceof ApiError ? err.message : 'Failed to update workspace.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleArchiveWorkspace = async () => {
    if (!currentWs || !canArchiveWorkspace) {
      return;
    }
    setArchiving(true);
    setArchiveError(null);
    try {
      await archiveWorkspaceRequest(currentWs.id);
      setConfirmArchive(false);
      await refreshWorkspaces();
    } catch (err) {
      setArchiveError(
        err instanceof ApiError ? err.message : 'Failed to archive workspace.'
      );
    } finally {
      setArchiving(false);
    }
  };

  const handleLogout = async () => {
    setSigningOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  const handleLogoutAll = async () => {
    setSigningOut(true);
    try {
      await logoutAll();
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#8B5CF6]">
            <Settings className="h-4 w-4" />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Settings</h1>
        </div>
        <p className="mt-1.5 text-sm text-[#A1AFC4]">
          Manage your active workspace configuration, account session, and live backend diagnostics.
        </p>
      </div>

      {/* Section 1: Active Workspace Settings + Design & Account */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <GlassCard variant="glass" padding="lg">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Layers className="h-4 w-4 text-[#8B5CF6]" />
              <h2 className="text-base font-semibold text-[#F8FAFC]">Workspace Settings</h2>
            </div>
            {currentWs && <Badge tone="violet">{currentWs.role}</Badge>}
          </div>

          {!currentWs ? (
            <div className="mt-5 rounded-2xl border border-white/[0.10] bg-[#11182A]/75 p-5 text-center">
              <p className="text-sm font-medium text-[#F8FAFC]">No active workspace selected</p>
              <p className="mt-1 text-xs text-[#A1AFC4]">
                Create a workspace to manage workspace details and permissions.
              </p>
              <Link
                to="/workspaces?create=1"
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[#8B5CF6] px-3.5 py-2 text-xs font-medium text-[#F8FAFC] shadow-violet-glow hover:bg-[#7C3AED] transition-colors"
              >
                <Plus className="h-3.5 w-3.5" />
                Create workspace
              </Link>
            </div>
          ) : (
            <>
              <p className="mt-1 text-xs text-[#A1AFC4]">
                {detailLoading
                  ? 'Loading workspace details...'
                  : `${currentWs.slug} · ${currentWs.memberCount ?? 1} members · ${currentWs.projectCount ?? 0} projects`}
              </p>

              {detailError && (
                <div
                  role="alert"
                  className="mt-3 flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3 py-2 text-xs text-[#F87171]"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{detailError}</span>
                </div>
              )}

              {canEditWorkspace ? (
                <form onSubmit={handleSaveWorkspace} className="mt-4 space-y-3.5" noValidate>
                  {saveError && (
                    <div
                      role="alert"
                      className="flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3 py-2 text-xs text-[#F87171]"
                    >
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{saveError}</span>
                    </div>
                  )}

                  {saveSuccess && (
                    <div
                      role="status"
                      className="flex items-center gap-2 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-3 py-2 text-xs text-[#34D399]"
                    >
                      <Check className="h-4 w-4 shrink-0" />
                      <span>{saveSuccess}</span>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="ws-edit-name"
                      className="mb-1 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Workspace name
                    </label>
                    <Input
                      id="ws-edit-name"
                      surface="solid"
                      required
                      value={editName}
                      onChange={(e) => {
                        hasEditedWorkspaceFormRef.current = true;
                        setEditName(e.target.value);
                      }}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="ws-edit-desc"
                      className="mb-1 block text-xs font-medium text-[#A1AFC4]"
                    >
                      Description
                    </label>
                    <Input
                      id="ws-edit-desc"
                      surface="solid"
                      value={editDescription}
                      onChange={(e) => {
                        hasEditedWorkspaceFormRef.current = true;
                        setEditDescription(e.target.value);
                      }}
                      placeholder="Describe this workspace's services or scope"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="ws-edit-org"
                        className="mb-1 block text-xs font-medium text-[#A1AFC4]"
                      >
                        Organization
                      </label>
                      <Input
                        id="ws-edit-org"
                        surface="solid"
                        value={editOrganization}
                        onChange={(e) => {
                          hasEditedWorkspaceFormRef.current = true;
                          setEditOrganization(e.target.value);
                        }}
                        placeholder="Optional"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="ws-edit-region"
                        className="mb-1 block text-xs font-medium text-[#A1AFC4]"
                      >
                        Region
                      </label>
                      <Input
                        id="ws-edit-region"
                        surface="solid"
                        value={editRegion}
                        onChange={(e) => {
                          hasEditedWorkspaceFormRef.current = true;
                          setEditRegion(e.target.value);
                        }}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end pt-1">
                    <Button type="submit" variant="primary" size="sm" disabled={saving}>
                      {saving ? 'Saving...' : 'Save changes'}
                    </Button>
                  </div>
                </form>
              ) : (
                <dl className="mt-4 divide-y divide-white/[0.08] text-xs">
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#718096]">Name</dt>
                    <dd className="font-medium text-[#F8FAFC]">{currentWs.name}</dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#718096]">Description</dt>
                    <dd className="max-w-xs truncate text-[#A1AFC4]">
                      {currentWs.description || '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#718096]">Organization</dt>
                    <dd className="text-[#F8FAFC]">{currentWs.organizationName || '—'}</dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#718096]">Region</dt>
                    <dd className="font-mono text-[#22D3EE]">{currentWs.region}</dd>
                  </div>
                  <p className="pt-3 text-[11px] text-[#718096]">
                    Only workspace owners and admins can edit workspace details.
                  </p>
                </dl>
              )}

              {canArchiveWorkspace && (
                <div className="mt-5 border-t border-white/[0.08] pt-4">
                  {archiveError && (
                    <p className="mb-2 text-xs text-[#F87171]">{archiveError}</p>
                  )}
                  {!confirmArchive ? (
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-medium text-[#F8FAFC]">Archive workspace</p>
                        <p className="text-[11px] text-[#718096]">
                          Hides workspace from active lists without deleting records.
                        </p>
                      </div>
                      <Button
                        variant="subtle"
                        size="sm"
                        onClick={() => setConfirmArchive(true)}
                        className="text-[#F87171] hover:text-[#F87171]"
                      >
                        <Archive className="h-3.5 w-3.5" />
                        Archive
                      </Button>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 p-3">
                      <p className="text-xs font-medium text-[#F8FAFC]">
                        Archive &ldquo;{currentWs.name}&rdquo;?
                      </p>
                      <p className="mt-1 text-[11px] text-[#A1AFC4]">
                        Members will no longer see this workspace in active navigation.
                      </p>
                      <div className="mt-3 flex items-center gap-2">
                        <Button
                          variant="subtle"
                          size="sm"
                          disabled={archiving}
                          onClick={() => void handleArchiveWorkspace()}
                          className="border-[#F87171]/40 text-[#F87171] hover:bg-[#F87171]/15"
                        >
                          {archiving ? 'Archiving...' : 'Confirm archive'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={archiving}
                          onClick={() => setConfirmArchive(false)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </GlassCard>

        <GlassCard variant="glass" padding="lg" className="flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <Palette className="h-4 w-4 text-[#22D3EE]" />
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                Account & Interface Details
              </h2>
            </div>
            <p className="mt-1 text-xs text-[#A1AFC4]">
              Active authentication session and surface styling configuration.
            </p>

            <dl className="mt-5 divide-y divide-white/[0.08] text-xs">
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#718096]">Authentication</dt>
                <dd>
                  <Badge tone="success" dot>
                    Active · Argon2id + JWT
                  </Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#718096]">Signed in as</dt>
                <dd className="font-medium text-[#F8FAFC]">{user?.email}</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#718096]">Theme</dt>
                <dd className="font-medium text-[#F8FAFC]">Deep Navy Glassmorphism</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#718096]">Primary Accent</dt>
                <dd className="inline-flex items-center gap-2 font-mono text-[#C4B5FD]">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#8B5CF6]" />
                  #8B5CF6
                </dd>
              </div>
            </dl>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5 border-t border-white/[0.08] pt-4">
            <Button
              variant="secondary"
              size="sm"
              disabled={signingOut}
              onClick={() => void handleLogout()}
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </Button>
            <Button
              variant="subtle"
              size="sm"
              disabled={signingOut}
              onClick={() => void handleLogoutAll()}
              className="text-[#F87171] hover:text-[#F87171]"
            >
              <ShieldOff className="h-3.5 w-3.5" />
              Sign out all devices
            </Button>
          </div>
        </GlassCard>
      </div>

      {/* Section 2: Active Sessions */}
      <ActiveSessionsSection />

      {/* Section 3: Workspace Members & Invitations */}
      {currentWs && (
        <WorkspaceMembersPanel
          workspace={currentWs}
          currentUserId={user?.id}
          onMembershipChanged={refreshWorkspaces}
        />
      )}

      {/* Section 3: Live System & Database Health */}
      <GlassCard variant="glass" padding="lg">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#F8FAFC]">System & Database Health</h2>
            <p className="mt-0.5 text-xs text-[#A1AFC4]">
              Live status reported directly by{' '}
              <code className="font-mono text-[#22D3EE]">GET /api/health</code>.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={refresh} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#8B5CF6]' : ''}`} />
            Refresh status
          </Button>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-white/[0.10] bg-[#11182A]/85 p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
                <Server className="h-4 w-4 text-[#3B82F6]" />
                Express API Server
              </div>
              <Badge
                tone={health?.server.status === 'up' ? 'success' : error ? 'error' : 'neutral'}
                dot
              >
                {health ? health.server.status : error ? 'unreachable' : 'checking...'}
              </Badge>
            </div>
            <p className="mt-2.5 text-xs text-[#A1AFC4]">
              {health
                ? `Environment: ${health.server.environment} · Uptime: ${health.server.uptimeSeconds}s`
                : error || 'Querying backend server...'}
            </p>
          </div>

          <div className="rounded-2xl border border-white/[0.10] bg-[#11182A]/85 p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
                <Database className="h-4 w-4 text-[#22D3EE]" />
                PostgreSQL Connection
              </div>
              <Badge
                tone={
                  health?.database.connected
                    ? 'success'
                    : health?.database.status === 'unconfigured'
                      ? 'warning'
                      : health?.database.status === 'disconnected'
                        ? 'error'
                        : 'neutral'
                }
                dot
              >
                {health ? health.database.status : 'unknown'}
              </Badge>
            </div>
            <p className="mt-2.5 text-xs text-[#A1AFC4]">
              {health?.database.message ||
                'Configure backend/.env to test live PostgreSQL connectivity.'}
            </p>
          </div>
        </div>
      </GlassCard>
    </div>
  );
};
