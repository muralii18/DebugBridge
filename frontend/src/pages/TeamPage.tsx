import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Layers,
  Mail,
  RefreshCw,
  Settings,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, BadgeTone } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { useAuth } from '../context/AuthContext';
import { ApiError, fetchWorkspaceMembersRequest } from '../services/api';
import { WorkspaceMemberOption } from '../types/project';

const ROLE_TONE: Record<WorkspaceMemberOption['role'], BadgeTone> = {
  owner: 'violet',
  admin: 'blue',
  member: 'cyan',
  viewer: 'neutral',
};

const ROLE_LABEL: Record<WorkspaceMemberOption['role'], string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  viewer: 'Viewer',
};

export const TeamPage: React.FC = () => {
  const { activeWorkspace, activeWorkspaceId, user } = useAuth();
  const [members, setMembers] = useState<WorkspaceMemberOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const handleRetry = useCallback(() => {
    setRetryTick((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (!activeWorkspaceId) {
      setMembers([]);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setMembers([]);

    fetchWorkspaceMembersRequest(activeWorkspaceId)
      .then((res) => {
        if (!cancelled) {
          setMembers(res.members);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof ApiError
              ? err.message
              : 'Unable to load workspace members.'
          );
          setMembers([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, retryTick]);

  return (
    <div className="space-y-6" data-testid="team-page">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#22D3EE]/35 bg-[#22D3EE]/15 text-[#22D3EE]">
              <Users className="h-4 w-4" />
            </span>
            <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Team</h1>
            {activeWorkspace && !loading && !error && (
              <Badge tone="neutral">
                {members.length} member{members.length === 1 ? '' : 's'}
              </Badge>
            )}
          </div>
          <p className="mt-1.5 text-sm text-[#A1AFC4]">
            {activeWorkspace
              ? `Active members and workspace roles in ${activeWorkspace.name}.`
              : 'Select or create an active workspace to view team members.'}
          </p>
        </div>

        <Link to="/settings">
          <Button variant="secondary" size="sm">
            <Settings className="h-3.5 w-3.5" />
            Manage Members & Invitations
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Button>
        </Link>
      </div>

      {/* No Active Workspace State */}
      {!activeWorkspaceId ? (
        <GlassCard variant="glass" padding="lg" data-testid="team-no-workspace">
          <div className="py-8 text-center">
            <Layers className="mx-auto h-8 w-8 text-[#718096]" />
            <h2 className="mt-3 text-base font-semibold text-[#F8FAFC]">
              No active workspace selected
            </h2>
            <p className="mt-1 text-xs text-[#A1AFC4]">
              Create or select a workspace to inspect its team members and roles.
            </p>
            <Link to="/workspaces" className="mt-4 inline-block">
              <Button variant="primary" size="sm">
                Go to Workspaces
              </Button>
            </Link>
          </div>
        </GlassCard>
      ) : loading ? (
        /* Loading State */
        <div
          data-testid="team-loading"
          className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-4"
        >
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="h-44 animate-pulse rounded-2xl border border-white/[0.08] bg-white/[0.04]"
            />
          ))}
        </div>
      ) : error ? (
        /* Error + Retry State */
        <GlassCard variant="glass" padding="lg" data-testid="team-error">
          <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5 text-sm text-[#F87171]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-medium">Could not load workspace members</p>
                <p className="mt-0.5 text-xs text-[#A1AFC4]">{error}</p>
              </div>
            </div>
            <Button variant="secondary" size="sm" onClick={handleRetry}>
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </div>
        </GlassCard>
      ) : members.length === 0 ? (
        /* Empty State */
        <GlassCard variant="glass" padding="lg" data-testid="team-empty">
          <div className="py-8 text-center">
            <Users className="mx-auto h-8 w-8 text-[#718096]" />
            <h2 className="mt-3 text-base font-semibold text-[#F8FAFC]">
              No active members found
            </h2>
            <p className="mt-1 text-xs text-[#A1AFC4]">
              Invite teammates and manage workspace roles from Settings.
            </p>
            <Link to="/settings" className="mt-4 inline-block">
              <Button variant="primary" size="sm">
                Open Settings
              </Button>
            </Link>
          </div>
        </GlassCard>
      ) : (
        /* Live Workspace Members Grid */
        <div
          data-testid="team-members-grid"
          className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3"
        >
          {members.map((member) => {
            const isCurrentUser = user?.id === member.userId;
            return (
              <GlassCard
                key={member.userId}
                variant="glass"
                interactive
                padding="md"
                data-testid="team-member-card"
                className="flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className={[
                          'flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[#F8FAFC] ring-2 ring-white/15',
                          member.avatarColor || 'bg-[#8B5CF6]',
                        ].join(' ')}
                      >
                        {member.initials}
                      </div>
                      <div className="min-w-0">
                        <h2 className="truncate text-sm font-semibold text-[#F8FAFC]">
                          {member.fullName}
                          {isCurrentUser && (
                            <span className="ml-1.5 text-[11px] font-normal text-[#718096]">
                              (you)
                            </span>
                          )}
                        </h2>
                        {member.jobTitle && (
                          <p className="truncate text-xs text-[#A1AFC4]">
                            {member.jobTitle}
                          </p>
                        )}
                      </div>
                    </div>
                    <Badge tone={ROLE_TONE[member.role]}>
                      {ROLE_LABEL[member.role]}
                    </Badge>
                  </div>

                  <p className="mt-4 flex items-center gap-2 truncate text-xs text-[#A1AFC4]">
                    <Mail className="h-3.5 w-3.5 shrink-0 text-[#718096]" />
                    <span className="truncate">{member.email}</span>
                  </p>
                </div>

                <div className="mt-5 flex items-center justify-between gap-2 border-t border-white/[0.08] pt-3 text-[11px] text-[#718096]">
                  <span>
                    Status:{' '}
                    <span className="capitalize text-[#A1AFC4]">
                      {member.status ?? 'active'}
                    </span>
                  </span>
                  {member.joinedAt && (
                    <span>
                      Joined {new Date(member.joinedAt).toLocaleDateString()}
                    </span>
                  )}
                </div>
              </GlassCard>
            );
          })}
        </div>
      )}
    </div>
  );
};
