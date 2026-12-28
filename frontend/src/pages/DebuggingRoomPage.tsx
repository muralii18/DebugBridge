import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  DoorOpen,
  PowerOff,
  Radio,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Socket } from 'socket.io-client';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { RoomChatPanel } from '../components/rooms/RoomChatPanel';
import { RoomHistoryPanel } from '../components/rooms/RoomHistoryPanel';
import { useAuth } from '../context/AuthContext';
import {
  ApiError,
  closeRoomRequest,
  fetchProjectDetailRequest,
  fetchRoomDetailRequest,
  performSingleFlightRefresh,
} from '../services/api';
import { createAuthenticatedRoomSocket } from '../services/socket';
import { ProjectRole } from '../types/project';
import {
  DebuggingRoomSummary,
  RoomErrorPayload,
  RoomJoinedPayload,
  RoomParticipant,
  RoomPresencePayload,
  TypingParticipant,
  TypingUpdatePayload,
} from '../types/room';

type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

const ROLE_TONE: Record<ProjectRole, 'violet' | 'blue' | 'cyan' | 'neutral'> = {
  lead: 'violet',
  contributor: 'blue',
  triager: 'cyan',
  viewer: 'neutral',
};

export const DebuggingRoomPage: React.FC = () => {
  const { roomId } = useParams<{ roomId: string }>();
  const navigate = useNavigate();
  const { user, activeWorkspaceId } = useAuth();

  const [room, setRoom] = useState<DebuggingRoomSummary | null>(null);
  const [effectiveRole, setEffectiveRole] = useState<ProjectRole>('viewer');
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const [typingUsers, setTypingUsers] = useState<TypingParticipant[]>([]);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  const [connectionState, setConnectionState] =
    useState<ConnectionState>('connecting');
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [reconnectFailed, setReconnectFailed] = useState(false);
  const [authLost, setAuthLost] = useState(false);
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);
  const [socketInstance, setSocketInstance] = useState<Socket | null>(null);
  const [roomJoined, setRoomJoined] = useState(false);
  const [socketError, setSocketError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [closingRoom, setClosingRoom] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const intentionalLeaveRef = useRef(false);
  const currentUserIdRef = useRef<string | null>(user?.id ?? null);
  currentUserIdRef.current = user?.id ?? null;

  const loadRoom = useCallback(async () => {
    if (!roomId) {
      setPageError('Invalid debugging room identifier.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setPageError(null);
    try {
      const res = await fetchRoomDetailRequest(roomId, activeWorkspaceId);
      setRoom(res.room);
      setParticipants(res.participants);

      const projRes = await fetchProjectDetailRequest(
        res.room.projectId,
        res.room.workspaceId
      );
      setEffectiveRole(projRes.project.effectiveRole);
    } catch (error) {
      setRoom(null);
      setParticipants([]);
      setPageError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load debugging room in this workspace.'
      );
    } finally {
      setLoading(false);
    }
  }, [roomId, activeWorkspaceId]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  useEffect(() => {
    if (!room || room.status !== 'active' || !roomId) {
      setConnectionState('disconnected');
      return;
    }

    intentionalLeaveRef.current = false;
    setConnectionState('connecting');
    setReconnectAttempt(0);
    setReconnectFailed(false);
    setAuthLost(false);
    setSocketError(null);

    const socket = createAuthenticatedRoomSocket();
    socketRef.current = socket;
    setSocketInstance(socket);
    setRoomJoined(false);

    const handleConnect = () => {
      setConnectionState('connected');
      setReconnectAttempt(0);
      setReconnectFailed(false);
      setAuthLost(false);
      setRoomJoined(false);
      setSocketError(null);
      socket.emit('room:join', { roomId });
    };

    const handleDisconnect = (reason: string) => {
      setRoomJoined(false);
      setTypingUsers([]);
      if (intentionalLeaveRef.current || reason === 'io client disconnect') {
        setConnectionState('disconnected');
      } else {
        setConnectionState('reconnecting');
      }
    };

    const handleReconnectAttempt = (attempt: number) => {
      if (intentionalLeaveRef.current) return;
      setConnectionState('reconnecting');
      setReconnectAttempt(attempt);
    };

    const handleReconnectFailed = () => {
      if (intentionalLeaveRef.current) return;
      setConnectionState('disconnected');
      setReconnectFailed(true);
      setSocketError(
        'Unable to reconnect automatically. Check your connection and retry.'
      );
    };

    const handleConnectError = async (err: Error) => {
      const msg = (err.message || '').toLowerCase();
      const isAuthIssue =
        msg.includes('token') ||
        msg.includes('auth') ||
        msg.includes('jwt') ||
        msg.includes('expired') ||
        msg.includes('session');

      if (isAuthIssue) {
        const refreshed = await performSingleFlightRefresh();
        if (refreshed && !intentionalLeaveRef.current) {
          setConnectionState('reconnecting');
          socket.connect();
          return;
        }

        intentionalLeaveRef.current = true;
        setAuthLost(true);
        setReconnectFailed(true);
        setConnectionState('disconnected');
        setTypingUsers([]);
        setSocketError(
          'Your session expired or was revoked. Please sign in again to continue.'
        );
        socket.disconnect();
        return;
      }

      setConnectionState('reconnecting');
      setSocketError(err.message || 'Unable to connect to real-time debugging room.');
    };

    const handleRoomJoined = (payload: RoomJoinedPayload) => {
      if (payload.roomId !== roomId) return;
      setRoom(payload.room);
      setParticipants(payload.participants);
      setTypingUsers(
        (payload.typingUsers ?? []).filter(
          (entry) => entry.userId !== currentUserIdRef.current
        )
      );
      setRoomJoined(true);
      setReconnectAttempt(0);
      setReconnectFailed(false);
      setSocketError(null);
      setHistoryRefreshToken((n) => n + 1);
    };

    const handleRoomPresence = (payload: RoomPresencePayload) => {
      if (payload.roomId !== roomId) return;
      setParticipants(payload.participants);
      if (payload.event === 'closed') {
        setTypingUsers([]);
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                status: 'closed',
                closedAt: new Date().toISOString(),
                participantCount: 0,
              }
            : prev
        );
        setNotice('This debugging room was closed.');
        setHistoryRefreshToken((n) => n + 1);
        intentionalLeaveRef.current = true;
        socket.disconnect();
      } else if (payload.event === 'left') {
        setTypingUsers((prev) =>
          prev.filter((entry) => entry.userId !== payload.userId)
        );
      }
    };

    const handleTypingUpdate = (payload: TypingUpdatePayload) => {
      if (payload.roomId !== roomId) return;
      setTypingUsers(
        payload.typingUsers.filter(
          (entry) => entry.userId !== currentUserIdRef.current
        )
      );
    };

    const handleRoomError = (payload: RoomErrorPayload) => {
      setSocketError(payload.message);
      if (payload.code === 'ROOM_CLOSED') {
        setTypingUsers([]);
        setParticipants([]);
        setRoomJoined(false);
        setRoom((prev) => (prev ? { ...prev, status: 'closed' } : prev));
        setHistoryRefreshToken((n) => n + 1);
        intentionalLeaveRef.current = true;
        socket.disconnect();
      } else if (
        payload.code === 'SESSION_REVOKED' ||
        payload.code === 'UNAUTHORIZED' ||
        payload.code === 'FORBIDDEN' ||
        payload.code === 'ROOM_NOT_FOUND'
      ) {
        setTypingUsers([]);
        setRoomJoined(false);
        intentionalLeaveRef.current = true;
        if (payload.code === 'SESSION_REVOKED' || payload.code === 'UNAUTHORIZED') {
          setAuthLost(true);
        }
        setConnectionState('disconnected');
        socket.disconnect();
      }
    };

    const handleBrowserOffline = () => {
      if (!intentionalLeaveRef.current) {
        setRoomJoined(false);
        setTypingUsers([]);
        setConnectionState('reconnecting');
      }
    };

    const handleBrowserOnline = () => {
      if (!intentionalLeaveRef.current && !socket.connected) {
        setConnectionState('reconnecting');
        setReconnectFailed(false);
        socket.connect();
      }
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('room:joined', handleRoomJoined);
    socket.on('room:presence', handleRoomPresence);
    socket.on('typing:update', handleTypingUpdate);
    socket.on('room:error', handleRoomError);
    socket.io.on('reconnect_attempt', handleReconnectAttempt);
    socket.io.on('reconnect_failed', handleReconnectFailed);
    window.addEventListener('offline', handleBrowserOffline);
    window.addEventListener('online', handleBrowserOnline);

    socket.connect();

    return () => {
      intentionalLeaveRef.current = true;
      if (socket.connected) {
        socket.emit('room:leave', { roomId });
      }
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('room:joined', handleRoomJoined);
      socket.off('room:presence', handleRoomPresence);
      socket.off('typing:update', handleTypingUpdate);
      socket.off('room:error', handleRoomError);
      socket.io.off('reconnect_attempt', handleReconnectAttempt);
      socket.io.off('reconnect_failed', handleReconnectFailed);
      window.removeEventListener('offline', handleBrowserOffline);
      window.removeEventListener('online', handleBrowserOnline);
      socket.disconnect();
      socketRef.current = null;
      setSocketInstance(null);
      setRoomJoined(false);
      setTypingUsers([]);
    };
  }, [room?.id, room?.status, roomId]);

  const handleLeaveRoom = () => {
    if (!room) return;
    intentionalLeaveRef.current = true;
    const socket = socketRef.current;
    if (socket && socket.connected) {
      socket.emit('room:leave', { roomId: room.id });
    }
    socket?.disconnect();
    navigate(`/bugs/${room.bugReportId}`);
  };

  const handleCloseRoom = async () => {
    if (!room) return;
    setClosingRoom(true);
    setSocketError(null);
    try {
      const res = await closeRoomRequest(
        room.id,
        room.workspaceId,
        room.projectId
      );
      setRoom(res.room);
      setParticipants([]);
      setTypingUsers([]);
      setHistoryRefreshToken((n) => n + 1);
      setConfirmClose(false);
      setNotice('Debugging room closed.');
      intentionalLeaveRef.current = true;
      socketRef.current?.disconnect();
    } catch (error) {
      setSocketError(
        error instanceof ApiError
          ? error.message
          : 'Unable to close debugging room.'
      );
      setConfirmClose(false);
    } finally {
      setClosingRoom(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Link
          to="/bugs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Bug Reports
        </Link>
        <GlassCard variant="glass" padding="lg">
          <div className="animate-pulse space-y-4">
            <div className="h-6 w-1/3 rounded bg-white/[0.08]" />
            <div className="h-24 w-full rounded bg-white/[0.05]" />
          </div>
        </GlassCard>
      </div>
    );
  }

  if (pageError || !room) {
    return (
      <div className="space-y-6">
        <Link
          to="/bugs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Bug Reports
        </Link>
        <GlassCard variant="glass" padding="lg">
          <div className="py-6 text-center">
            <AlertCircle className="mx-auto h-10 w-10 text-[#F87171]" />
            <h1 className="mt-3 text-lg font-semibold text-[#F8FAFC]">
              Debugging Room Unavailable
            </h1>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
              {pageError ?? 'This debugging room could not be accessed.'}
            </p>
            <div className="mt-5">
              <Link to="/bugs">
                <Button variant="primary" size="md">
                  Return to Bug Reports
                </Button>
              </Link>
            </div>
          </div>
        </GlassCard>
      </div>
    );
  }

  const handleRetryConnection = () => {
    const socket = socketRef.current;
    if (!socket || !room || room.status !== 'active') return;
    intentionalLeaveRef.current = false;
    setReconnectFailed(false);
    setReconnectAttempt(0);
    setSocketError(null);
    setConnectionState('connecting');
    socket.connect();
  };

  const canCloseRoom =
    room.status === 'active' &&
    effectiveRole !== 'viewer' &&
    (effectiveRole === 'lead' || room.createdBy === user?.id);

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/bugs/${room.bugReportId}`}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1AFC4] transition-colors hover:text-[#F8FAFC]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to {room.bugIssueKey}
        </Link>

        <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#22D3EE]/35 bg-[#22D3EE]/15 text-[#22D3EE]">
                <Radio className="h-4 w-4" />
              </span>
              <span className="rounded-md border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-[#C4B5FD]">
                {room.bugIssueKey}
              </span>
              <Badge
                tone={room.status === 'active' ? 'success' : 'neutral'}
                dot
              >
                Room: {room.status}
              </Badge>

              {room.status === 'active' && (
                <Badge
                  tone={
                    connectionState === 'connected'
                      ? 'cyan'
                      : connectionState === 'reconnecting' ||
                          connectionState === 'connecting'
                        ? 'warning'
                        : 'error'
                  }
                >
                  <span className="inline-flex items-center gap-1">
                    {connectionState === 'connected' ? (
                      <Wifi className="h-3 w-3" />
                    ) : (
                      <WifiOff className="h-3 w-3" />
                    )}
                    {connectionState}
                  </span>
                </Badge>
              )}
            </div>

            <h1 className="mt-2.5 text-2xl font-semibold tracking-tight text-[#F8FAFC]">
              Debugging Room · {room.bugTitle}
            </h1>
            <p className="mt-1 text-xs text-[#A1AFC4]">
              Project: {room.projectName}
              {room.createdByName ? ` · Started by ${room.createdByName}` : ''}
              {room.closedAt
                ? ` · Closed ${new Date(room.closedAt).toLocaleString()}`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button variant="secondary" size="md" onClick={handleLeaveRoom}>
              <DoorOpen className="h-4 w-4" />
              Leave Room
            </Button>

            {canCloseRoom && !confirmClose && (
              <Button
                variant="subtle"
                size="md"
                onClick={() => setConfirmClose(true)}
                className="border-[#F87171]/35 text-[#F87171] hover:bg-[#F87171]/15"
              >
                <PowerOff className="h-4 w-4" />
                Close Room
              </Button>
            )}

            {canCloseRoom && confirmClose && (
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={closingRoom}
                  onClick={() => setConfirmClose(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={closingRoom}
                  onClick={() => void handleCloseRoom()}
                  className="bg-[#DC2626] border-[#EF4444] hover:bg-[#B91C1C]"
                >
                  {closingRoom ? 'Closing...' : 'Confirm Close Room'}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-4 py-3 text-sm text-[#34D399]"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {connectionState === 'reconnecting' && room.status === 'active' && (
        <div
          role="status"
          data-testid="room-reconnecting-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FBBF24]/35 bg-[#FBBF24]/10 px-4 py-3 text-sm text-[#FBBF24]"
        >
          <div className="flex items-center gap-2">
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>
              Real-time connection lost. Reconnecting automatically
              {reconnectAttempt > 0 ? ` (attempt ${reconnectAttempt})` : '...'}
            </span>
          </div>
        </div>
      )}

      {socketError && (
        <div
          role="alert"
          data-testid="room-socket-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-sm text-[#F87171]"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{socketError}</span>
          </div>
          <div className="flex items-center gap-2">
            {authLost ? (
              <Link to="/login">
                <Button size="sm" variant="primary">
                  Sign In
                </Button>
              </Link>
            ) : (
              reconnectFailed &&
              room.status === 'active' && (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="retry-connection-btn"
                  onClick={handleRetryConnection}
                >
                  Retry Connection
                </Button>
              )
            )}
          </div>
        </div>
      )}

      {room.status === 'closed' ? (
        <GlassCard variant="glass" padding="lg">
          <div className="py-6 text-center">
            <PowerOff className="mx-auto h-9 w-9 text-[#A1AFC4]" />
            <h2 className="mt-3 text-base font-semibold text-[#F8FAFC]">
              Debugging Room Closed
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#A1AFC4]">
              This debugging session is closed and no longer accepts live connections.
              Return to the bug report to start a new debugging room if needed.
            </p>
            <div className="mt-5">
              <Link to={`/bugs/${room.bugReportId}`}>
                <Button variant="primary" size="md">
                  Return to {room.bugIssueKey}
                </Button>
              </Link>
            </div>
          </div>
        </GlassCard>
      ) : (
        <GlassCard variant="glass" padding="lg">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-[#22D3EE]" />
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                Connected Participants
              </h2>
              <span data-testid="room-participant-count">
                <Badge tone="cyan">{participants.length}</Badge>
              </span>
            </div>
            <span className="text-xs text-[#718096]">
              Live presence updates automatically across tabs
            </span>
          </div>

          {participants.length === 0 ? (
            <p className="mt-4 rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-6 text-center text-sm text-[#A1AFC4]">
              {connectionState === 'connected'
                ? 'Waiting for participant sync...'
                : 'Connecting to debugging room...'}
            </p>
          ) : (
            <div
              className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
              data-testid="room-participants-list"
            >
              {participants.map((participant) => (
                <div
                  key={participant.userId}
                  data-testid="room-participant-card"
                  className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.10] bg-[#11182A]/85 p-3.5"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative shrink-0">
                      <span
                        className="inline-flex h-9 w-9 items-center justify-center rounded-full text-xs font-semibold text-[#F8FAFC] ring-2 ring-[#34D399]/50"
                        style={{
                          backgroundColor: participant.avatarColor ?? '#3B82F6',
                        }}
                      >
                        {participant.initials}
                      </span>
                      <span
                        aria-label="Online"
                        className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#11182A] bg-[#34D399]"
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-[#F8FAFC]">
                          {participant.fullName}
                        </span>
                        {participant.userId === user?.id && (
                          <Badge tone="neutral">You</Badge>
                        )}
                      </div>
                      <div className="truncate text-xs text-[#718096]">
                        {participant.email}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <Badge tone={ROLE_TONE[participant.role]}>
                      {participant.role}
                    </Badge>
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#34D399]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#34D399]" />
                      Online
                      {participant.connectionCount > 1
                        ? ` · ${participant.connectionCount} tabs`
                        : ''}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </GlassCard>
      )}

      <RoomChatPanel
        room={room}
        socket={socketInstance}
        roomJoined={roomJoined}
        connectionState={connectionState}
        typingUsers={typingUsers}
        currentUserId={user?.id ?? null}
        currentUserName={user?.fullName ?? null}
        currentUserInitials={user?.initials ?? null}
        currentUserAvatarColor={user?.avatarColor ?? null}
      />

      <RoomHistoryPanel
        room={room}
        socket={socketInstance}
        roomJoined={roomJoined}
        historyRefreshToken={historyRefreshToken}
      />
    </div>
  );
};
