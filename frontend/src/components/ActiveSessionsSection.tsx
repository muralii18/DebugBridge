import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Laptop,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  ApiError,
  fetchAuthSessionsRequest,
  revokeAuthSessionRequest,
} from '../services/api';
import { AuthSessionItem } from '../types/auth';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { GlassCard } from './ui/GlassCard';

const formatDeviceSummary = (
  userAgent: string | null
): { label: string; isMobile: boolean } => {
  if (!userAgent || userAgent.trim().length === 0) {
    return { label: 'Unknown browser or device', isMobile: false };
  }

  const ua = userAgent.toLowerCase();
  const isMobile = /iphone|ipad|android|mobile/.test(ua);

  let browser = 'Browser';
  if (ua.includes('edg/')) browser = 'Edge';
  else if (ua.includes('chrome/') && !ua.includes('edg/')) browser = 'Chrome';
  else if (ua.includes('firefox/')) browser = 'Firefox';
  else if (ua.includes('safari/') && !ua.includes('chrome/')) browser = 'Safari';

  let os = '';
  if (ua.includes('windows')) os = 'Windows';
  else if (ua.includes('mac os') || ua.includes('macintosh')) os = 'macOS';
  else if (ua.includes('iphone') || ua.includes('ipad')) os = 'iOS';
  else if (ua.includes('android')) os = 'Android';
  else if (ua.includes('linux')) os = 'Linux';

  return {
    label: os ? `${browser} on ${os}` : browser,
    isMobile,
  };
};

const formatDateTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return date.toLocaleString();
};

export const ActiveSessionsSection: React.FC = () => {
  const [sessions, setSessions] = useState<AuthSessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmSessionId, setConfirmSessionId] = useState<string | null>(null);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);

  const loadSessions = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await fetchAuthSessionsRequest(signal);
      if (!signal?.aborted) {
        setSessions(res.sessions);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (!signal?.aborted) {
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to load active sessions.'
        );
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadSessions(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadSessions]);

  const handleConfirmRevoke = async (session: AuthSessionItem) => {
    if (session.isCurrent || revokingSessionId) {
      return;
    }

    setActionError(null);
    setFeedback(null);
    setRevokingSessionId(session.id);

    try {
      await revokeAuthSessionRequest(session.id);
      setConfirmSessionId(null);
      await loadSessions(undefined, true);
      setFeedback('Session revoked successfully.');
    } catch (err) {
      setActionError(
        err instanceof ApiError
          ? err.message
          : 'Unable to revoke the selected session.'
      );
    } finally {
      setRevokingSessionId(null);
    }
  };

  return (
    <GlassCard
      variant="glass"
      padding="lg"
      data-testid="active-sessions-section"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-[#F8FAFC]">Active Sessions</h2>
            {!loading && !error && (
              <Badge tone="neutral">
                {sessions.length} active
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[#A1AFC4]">
            Signed-in browsers and devices associated with your account. You can revoke
            any other active session below.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          disabled={loading || refreshing || revokingSessionId !== null}
          data-testid="refresh-sessions-btn"
          onClick={() => {
            setFeedback(null);
            setActionError(null);
            void loadSessions(undefined, sessions.length > 0);
          }}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading || refreshing ? 'animate-spin text-[#8B5CF6]' : ''}`}
          />
          Refresh
        </Button>
      </div>

      {feedback && (
        <div
          role="status"
          data-testid="sessions-feedback"
          className="mt-4 flex items-center gap-2 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-3.5 py-2.5 text-xs text-[#34D399]"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          data-testid="sessions-action-error"
          className="mt-4 flex items-center gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {loading ? (
        <div data-testid="sessions-loading" className="mt-4 space-y-2.5">
          {Array.from({ length: 2 }).map((_, idx) => (
            <div
              key={idx}
              className="h-16 animate-pulse rounded-2xl border border-white/[0.08] bg-white/[0.04]"
            />
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          data-testid="sessions-error"
          className="mt-4 flex flex-col items-start justify-between gap-3 rounded-2xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-xs text-[#F87171] sm:flex-row sm:items-center"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadSessions()}
          >
            Retry
          </Button>
        </div>
      ) : sessions.length === 0 ? (
        <div
          data-testid="sessions-empty"
          className="mt-4 rounded-2xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-6 text-center text-xs text-[#A1AFC4]"
        >
          No active sessions found.
        </div>
      ) : (
        <div data-testid="sessions-list" className="mt-4 space-y-3">
          {sessions.map((session) => {
            const device = formatDeviceSummary(session.userAgent);
            const DeviceIcon = device.isMobile ? Smartphone : Laptop;
            const isConfirming = confirmSessionId === session.id;
            const isRevoking = revokingSessionId === session.id;

            return (
              <div
                key={session.id}
                data-testid={
                  session.isCurrent ? 'session-item-current' : 'session-item-other'
                }
                className="flex flex-col gap-3 rounded-2xl border border-white/[0.10] bg-[#11182A]/85 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.10] bg-white/[0.05] text-[#22D3EE]">
                    <DeviceIcon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium text-[#F8FAFC]">
                        {device.label}
                      </p>
                      {session.isCurrent && (
                        <Badge tone="success" dot>
                          Current session
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-[#A1AFC4]">
                      Signed in: {formatDateTime(session.createdAt)} · Expires:{' '}
                      {formatDateTime(session.expiresAt)}
                    </p>
                  </div>
                </div>

                {session.isCurrent ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-[#34D399]">
                    <ShieldCheck className="h-4 w-4" />
                    Active on this device
                  </span>
                ) : isConfirming ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isRevoking}
                      onClick={() => setConfirmSessionId(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="subtle"
                      size="sm"
                      disabled={isRevoking}
                      data-testid="confirm-revoke-session-btn"
                      onClick={() => void handleConfirmRevoke(session)}
                      className="border border-[#F87171]/35 bg-[#F87171]/15 text-[#F87171] hover:bg-[#F87171]/25 hover:text-[#F87171]"
                    >
                      {isRevoking ? 'Revoking...' : 'Confirm revoke'}
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="subtle"
                    size="sm"
                    disabled={revokingSessionId !== null}
                    data-testid="revoke-session-btn"
                    onClick={() => {
                      setActionError(null);
                      setFeedback(null);
                      setConfirmSessionId(session.id);
                    }}
                    className="shrink-0 text-[#F87171] hover:text-[#F87171]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Revoke
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </GlassCard>
  );
};
