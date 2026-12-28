import React, { useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, MailCheck } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { useAuth } from '../context/AuthContext';
import { acceptWorkspaceInvitationRequest, ApiError } from '../services/api';

export const AcceptInvitationPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, refreshWorkspaces, selectWorkspace } = useAuth();

  const token = searchParams.get('token')?.trim() ?? '';

  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acceptedWorkspace, setAcceptedWorkspace] = useState<{
    id: string;
    name: string;
    role: string;
  } | null>(null);

  const handleAccept = async () => {
    if (!token) {
      setError('Invitation link is missing a valid token.');
      return;
    }

    setError(null);
    setAccepting(true);
    try {
      const res = await acceptWorkspaceInvitationRequest(token);
      await refreshWorkspaces();
      selectWorkspace(res.workspace.id);
      setAcceptedWorkspace({
        id: res.workspace.id,
        name: res.workspace.name,
        role: res.workspace.role,
      });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to accept this workspace invitation.'
      );
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl py-8">
      <GlassCard variant="elevated" padding="lg">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 text-[#8B5CF6]">
            <MailCheck className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">
              Workspace Invitation
            </h1>
            <p className="text-xs text-[#A1AFC4]">
              Signed in as <strong className="text-[#F8FAFC]">{user?.email}</strong>
            </p>
          </div>
        </div>

        {!token ? (
          <div className="mt-6 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 p-4 text-sm text-[#F87171]">
            This URL does not contain an invitation token. Ask a workspace owner or
            admin for a valid invitation link.
          </div>
        ) : acceptedWorkspace ? (
          <div className="mt-6 space-y-4">
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 p-4 text-sm text-[#34D399]"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-medium">
                  Joined &ldquo;{acceptedWorkspace.name}&rdquo; successfully!
                </p>
                <p className="mt-1 text-xs text-[#34D399]/90">
                  Assigned workspace role:{' '}
                  <Badge tone="success">{acceptedWorkspace.role}</Badge>
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="primary"
                size="md"
                onClick={() => navigate('/settings', { replace: true })}
              >
                Open Workspace Settings
                <ArrowRight className="h-4 w-4" />
              </Button>
              <Link to="/dashboard">
                <Button variant="secondary" size="md">
                  Go to Dashboard
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            <p className="text-sm text-[#A1AFC4]">
              Accept this invitation to gain access to the workspace under your signed-in
              account email (<span className="text-[#F8FAFC]">{user?.email}</span>).
            </p>

            {error && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-sm text-[#F87171]"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button
                variant="primary"
                size="md"
                onClick={() => void handleAccept()}
                disabled={accepting}
              >
                {accepting ? 'Accepting invitation...' : 'Accept Invitation'}
              </Button>
              <Link to="/workspaces">
                <Button variant="ghost" size="md" disabled={accepting}>
                  Cancel
                </Button>
              </Link>
            </div>
          </div>
        )}
      </GlassCard>
    </div>
  );
};
