import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Copy,
  Link as LinkIcon,
  Mail,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { GlassCard } from './ui/GlassCard';
import { Input } from './ui/Input';
import {
  ApiError,
  fetchWorkspaceInvitationsRequest,
  fetchWorkspaceMembersRequest,
  inviteWorkspaceMemberRequest,
  removeWorkspaceMemberRequest,
  revokeWorkspaceInvitationRequest,
  updateWorkspaceMemberRoleRequest,
} from '../services/api';
import { UserWorkspaceSummary } from '../types/auth';
import { WorkspaceMemberOption } from '../types/project';
import {
  InvitationRole,
  WorkspaceInvitationSummary,
  WorkspaceRole,
} from '../types/workspaceMember';

interface WorkspaceMembersPanelProps {
  workspace: UserWorkspaceSummary;
  currentUserId?: string;
  onMembershipChanged: () => Promise<unknown>;
}

const ROLE_OPTIONS: WorkspaceRole[] = ['owner', 'admin', 'member', 'viewer'];
const INVITE_ROLE_OPTIONS: InvitationRole[] = ['member', 'admin', 'viewer'];

const ROLE_TONE: Record<WorkspaceRole, 'violet' | 'blue' | 'cyan' | 'neutral'> = {
  owner: 'violet',
  admin: 'blue',
  member: 'cyan',
  viewer: 'neutral',
};

export const WorkspaceMembersPanel: React.FC<WorkspaceMembersPanelProps> = ({
  workspace,
  currentUserId,
  onMembershipChanged,
}) => {
  const [members, setMembers] = useState<WorkspaceMemberOption[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitationSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InvitationRole>('member');
  const [inviting, setInviting] = useState(false);
  const [generatedInviteLink, setGeneratedInviteLink] = useState<string | null>(null);
  const [deliveryNote, setDeliveryNote] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Per-row busy indicators
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const canManage = workspace.role === 'owner' || workspace.role === 'admin';
  const isOwner = workspace.role === 'owner';

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const membersPromise = fetchWorkspaceMembersRequest(workspace.id);
      const invitationsPromise = canManage
        ? fetchWorkspaceInvitationsRequest(workspace.id)
        : Promise.resolve(null);

      const [membersRes, invitationsRes] = await Promise.all([
        membersPromise,
        invitationsPromise,
      ]);

      setMembers(membersRes.members);
      setInvitations(invitationsRes ? invitationsRes.invitations : []);
    } catch (error) {
      setLoadError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load workspace members.'
      );
    } finally {
      setLoading(false);
    }
  }, [workspace.id, canManage]);

  useEffect(() => {
    setActionError(null);
    setFeedback(null);
    setGeneratedInviteLink(null);
    setDeliveryNote(null);
    setCopiedLink(false);
    void loadData();
  }, [loadData]);

  const ownerCount = useMemo(
    () => members.filter((m) => m.role === 'owner').length,
    [members]
  );

  const handleInviteSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canManage) return;

    setActionError(null);
    setFeedback(null);
    setGeneratedInviteLink(null);
    setDeliveryNote(null);
    setCopiedLink(false);

    const normalizedEmail = inviteEmail.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalizedEmail)) {
      setActionError('Please enter a valid email address to invite.');
      return;
    }

    setInviting(true);
    try {
      const res = await inviteWorkspaceMemberRequest(workspace.id, {
        email: normalizedEmail,
        role: inviteRole,
      });

      setInviteEmail('');
      setInviteRole('member');
      setFeedback(
        `Invitation created for ${res.invitation.email} (${res.invitation.role}).`
      );
      if (res.delivery.mode === 'development_link' && res.delivery.inviteLink) {
        setGeneratedInviteLink(res.delivery.inviteLink);
      }
      setDeliveryNote(res.delivery.note);
      await loadData();
    } catch (error) {
      setActionError(
        error instanceof ApiError
          ? error.message
          : 'Unable to create workspace invitation.'
      );
    } finally {
      setInviting(false);
    }
  };

  const handleCopyInviteLink = async () => {
    if (!generatedInviteLink || typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(generatedInviteLink);
      setCopiedLink(true);
    } catch {
      setCopiedLink(false);
    }
  };

  const handleRevokeInvitation = async (invitation: WorkspaceInvitationSummary) => {
    if (!canManage) return;
    setActionError(null);
    setFeedback(null);
    setRevokingId(invitation.id);

    try {
      await revokeWorkspaceInvitationRequest(workspace.id, invitation.id);
      setFeedback(`Revoked pending invitation for ${invitation.email}.`);
      await loadData();
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to revoke invitation.'
      );
    } finally {
      setRevokingId(null);
    }
  };

  const handleRoleChange = async (
    member: WorkspaceMemberOption,
    nextRole: WorkspaceRole
  ) => {
    if (!canManage || member.role === nextRole) return;
    setActionError(null);
    setFeedback(null);
    setBusyUserId(member.userId);

    try {
      const res = await updateWorkspaceMemberRoleRequest(
        workspace.id,
        member.userId,
        nextRole
      );
      setMembers((prev) =>
        prev.map((m) => (m.userId === member.userId ? res.member : m))
      );
      setFeedback(`Updated ${member.fullName}'s role to ${res.member.role}.`);
      await onMembershipChanged();
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to update member role.'
      );
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRemoveMember = async (member: WorkspaceMemberOption) => {
    if (!canManage) return;
    setActionError(null);
    setFeedback(null);
    setBusyUserId(member.userId);

    try {
      await removeWorkspaceMemberRequest(workspace.id, member.userId);
      setMembers((prev) => prev.filter((item) => item.userId !== member.userId));
      await Promise.all([loadData(), onMembershipChanged()]);
      setFeedback(`Removed ${member.fullName} from ${workspace.name}.`);
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Unable to remove workspace member.'
      );
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <GlassCard variant="glass" padding="lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <Users className="h-4 w-4 text-[#22D3EE]" />
          <h2 className="text-base font-semibold text-[#F8FAFC]">Workspace Members</h2>
          <Badge tone="neutral">{members.length}</Badge>
        </div>
        <span className="text-xs text-[#A1AFC4]">
          {canManage
            ? 'Invite teammates, adjust workspace roles, and manage pending invitations.'
            : 'Read-only directory. Only workspace owners and admins can manage members.'}
        </span>
      </div>

      {feedback && (
        <div
          role="status"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-3.5 py-2.5 text-xs text-[#34D399]"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {feedback}
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="font-medium text-[#34D399]/80 hover:text-[#34D399]"
          >
            Dismiss
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="mt-4 flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="mt-4 flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Invite Member Interface (Owners & Admins only) */}
      {canManage && (
        <form
          onSubmit={handleInviteSubmit}
          noValidate
          className="mt-4 rounded-xl border border-white/[0.10] bg-[#11182A]/75 p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
            <Mail className="h-3.5 w-3.5 text-[#8B5CF6]" />
            Invite Workspace Member
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_160px_auto]">
            <div>
              <label htmlFor="invite-member-email" className="sr-only">
                Invitee email address
              </label>
              <Input
                id="invite-member-email"
                type="email"
                surface="solid"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@company.com"
                disabled={inviting}
                required
              />
            </div>

            <div>
              <label htmlFor="invite-member-role" className="sr-only">
                Invited workspace role
              </label>
              <select
                id="invite-member-role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as InvitationRole)}
                disabled={inviting}
                className="w-full rounded-xl border border-white/[0.12] bg-[#151E33] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
              >
                {INVITE_ROLE_OPTIONS.map((roleOpt) => (
                  <option key={roleOpt} value={roleOpt}>
                    {roleOpt}
                  </option>
                ))}
              </select>
            </div>

            <Button type="submit" variant="primary" size="md" disabled={inviting}>
              <UserPlus className="h-4 w-4" />
              {inviting ? 'Inviting...' : 'Send Invite'}
            </Button>
          </div>

          {(generatedInviteLink || deliveryNote) && (
            <div className="rounded-xl border border-[#22D3EE]/30 bg-[#22D3EE]/[0.06] p-3 text-xs space-y-2">
              {deliveryNote && <p className="text-[#67E8F9]">{deliveryNote}</p>}
              {generatedInviteLink && (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-1.5 min-w-0 font-mono text-[11px] text-[#F8FAFC]">
                    <LinkIcon className="h-3.5 w-3.5 shrink-0 text-[#22D3EE]" />
                    <span className="truncate" data-testid="dev-invite-link">
                      {generatedInviteLink}
                    </span>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCopyInviteLink()}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedLink ? 'Copied' : 'Copy link'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </form>
      )}

      {/* Active Members List */}
      <div className="mt-5">
        <div className="text-xs font-medium uppercase tracking-wider text-[#718096]">
          Active Members
        </div>

        {loading && members.length === 0 ? (
          <div className="mt-3 space-y-2.5 animate-pulse">
            <div className="h-12 rounded-xl bg-white/[0.06]" />
            <div className="h-12 rounded-xl bg-white/[0.06]" />
          </div>
        ) : (
          <div className="mt-2 divide-y divide-white/[0.08]">
            {members.map((member) => {
              const isOnlyOwner = member.role === 'owner' && ownerCount <= 1;
              const isTargetOwner = member.role === 'owner';
              const callerRestrictedOnTarget = !isOwner && isTargetOwner;
              const isBusy = busyUserId === member.userId;
              const isSelf = currentUserId === member.userId;

              return (
                <div
                  key={member.userId}
                  className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[#F8FAFC] ring-1 ring-white/15"
                      style={{ backgroundColor: member.avatarColor ?? '#3B82F6' }}
                    >
                      {member.initials}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-[#F8FAFC]">
                          {member.fullName}
                        </span>
                        {isSelf && <Badge tone="neutral">You</Badge>}
                        <Badge tone="success">{member.status ?? 'active'}</Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#718096]">
                        <span className="truncate">{member.email}</span>
                        {member.joinedAt && (
                          <span>
                            · Joined {new Date(member.joinedAt).toLocaleDateString()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5">
                    {canManage ? (
                      <>
                        <select
                          aria-label={`Workspace role for ${member.fullName}`}
                          value={member.role}
                          disabled={
                            isBusy || callerRestrictedOnTarget || isOnlyOwner
                          }
                          onChange={(e) =>
                            void handleRoleChange(member, e.target.value as WorkspaceRole)
                          }
                          className="rounded-lg border border-white/[0.12] bg-[#11182A] px-2.5 py-1.5 text-xs text-[#F8FAFC] focus:border-[#8B5CF6]/70 focus:outline-none disabled:opacity-60"
                        >
                          {ROLE_OPTIONS.map((roleOpt) => (
                            <option
                              key={roleOpt}
                              value={roleOpt}
                              disabled={
                                (!isOwner && roleOpt === 'owner') ||
                                (isOnlyOwner && roleOpt !== 'owner')
                              }
                            >
                              {roleOpt}
                            </option>
                          ))}
                        </select>

                        <Button
                          variant="subtle"
                          size="sm"
                          disabled={isBusy || callerRestrictedOnTarget || isOnlyOwner}
                          title={
                            isOnlyOwner
                              ? 'Assign another owner before removing the final owner'
                              : callerRestrictedOnTarget
                                ? 'Only workspace owners can remove an owner'
                                : `Remove ${member.fullName}`
                          }
                          aria-label={`Remove ${member.fullName}`}
                          onClick={() => void handleRemoveMember(member)}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                          Remove
                        </Button>
                      </>
                    ) : (
                      <Badge tone={ROLE_TONE[member.role]}>{member.role}</Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pending Invitations (Owners & Admins only) */}
      {canManage && (
        <div className="mt-6 border-t border-white/[0.08] pt-5">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-[#FBBF24]" />
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Pending Invitations</h3>
            <Badge tone="neutral">{invitations.length}</Badge>
          </div>

          {invitations.length === 0 ? (
            <p className="mt-2.5 text-xs text-[#718096]">
              No pending invitations for this workspace.
            </p>
          ) : (
            <div className="mt-3 divide-y divide-white/[0.08]">
              {invitations.map((inv) => (
                <div
                  key={inv.id}
                  className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-[#F8FAFC]">
                        {inv.email}
                      </span>
                      <Badge tone={ROLE_TONE[inv.role]}>{inv.role}</Badge>
                      <Badge tone="warning">{inv.status}</Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-[#718096]">
                      Expires {new Date(inv.expiresAt).toLocaleString()}
                      {inv.invitedByName ? ` · Invited by ${inv.invitedByName}` : ''}
                    </p>
                  </div>

                  <Button
                    variant="subtle"
                    size="sm"
                    disabled={revokingId === inv.id}
                    aria-label={`Revoke invitation for ${inv.email}`}
                    onClick={() => void handleRevokeInvitation(inv)}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-[#F87171]" />
                    {revokingId === inv.id ? 'Revoking...' : 'Revoke'}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </GlassCard>
  );
};
