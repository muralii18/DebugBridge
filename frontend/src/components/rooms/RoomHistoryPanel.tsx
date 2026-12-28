import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  DoorClosed,
  History,
  Loader2,
  LogIn,
  LogOut,
  PlusCircle,
  RefreshCw,
} from 'lucide-react';
import { Socket } from 'socket.io-client';
import { ApiError, fetchRoomHistoryRequest } from '../../services/api';
import {
  DebuggingRoomSummary,
  RoomHistoryEvent,
  RoomHistoryEventType,
  RoomHistorySocketPayload,
} from '../../types/room';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { GlassCard } from '../ui/GlassCard';

const HISTORY_PAGE_SIZE = 30;

interface RoomHistoryPanelProps {
  room: DebuggingRoomSummary;
  socket: Socket | null;
  roomJoined: boolean;
  historyRefreshToken?: number;
}

const compareEvents = (a: RoomHistoryEvent, b: RoomHistoryEvent): number => {
  const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (!Number.isNaN(timeDiff) && timeDiff !== 0) {
    return timeDiff;
  }
  return a.id.localeCompare(b.id);
};

const mergeHistoryEvents = (
  existing: RoomHistoryEvent[],
  incoming: RoomHistoryEvent[]
): RoomHistoryEvent[] => {
  const byId = new Map<string, RoomHistoryEvent>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort(compareEvents);
};

const describeHistoryEvent = (
  event: RoomHistoryEvent
): {
  label: string;
  tone: 'violet' | 'cyan' | 'neutral' | 'warning';
  Icon: typeof History;
} => {
  switch (event.eventType as RoomHistoryEventType) {
    case 'room_created':
      return {
        label: 'created the debugging room',
        tone: 'violet',
        Icon: PlusCircle,
      };
    case 'participant_joined':
      return {
        label: 'joined the debugging room',
        tone: 'cyan',
        Icon: LogIn,
      };
    case 'participant_left': {
      const reason =
        typeof event.metadata?.reason === 'string' ? event.metadata.reason : null;
      return {
        label:
          reason === 'disconnect'
            ? 'disconnected from the room'
            : reason === 'access_revoked' || reason === 'session_revoked'
              ? 'lost room session access'
              : 'left the debugging room',
        tone: 'neutral',
        Icon: LogOut,
      };
    }
    case 'room_closed':
      return {
        label: 'closed the debugging room',
        tone: 'warning',
        Icon: DoorClosed,
      };
    case 'session_ended':
    default:
      return {
        label: 'ended the debugging session',
        tone: 'neutral',
        Icon: History,
      };
  }
};

const formatEventTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const RoomHistoryPanel: React.FC<RoomHistoryPanelProps> = ({
  room,
  socket,
  roomJoined,
  historyRefreshToken = 0,
}) => {
  const [events, setEvents] = useState<RoomHistoryEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [nextBeforeCursor, setNextBeforeCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasLoadedInitialRef = useRef(false);
  const prevJoinedRef = useRef(false);
  const latestCursorRef = useRef<string | null>(null);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchRoomHistoryRequest(
        room.id,
        { limit: HISTORY_PAGE_SIZE },
        room.workspaceId,
        room.projectId
      );
      setEvents((prev) => mergeHistoryEvents(prev, res.events));
      setHasMoreOlder(res.hasMoreOlder);
      setNextBeforeCursor(res.nextBeforeCursor);
      if (res.latestCursor) {
        latestCursorRef.current = res.latestCursor;
      }
      hasLoadedInitialRef.current = true;
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load room session history.'
      );
    } finally {
      setLoading(false);
    }
  }, [room.id, room.projectId, room.workspaceId]);

  useEffect(() => {
    setEvents([]);
    setHasMoreOlder(false);
    setNextBeforeCursor(null);
    setError(null);
    hasLoadedInitialRef.current = false;
    prevJoinedRef.current = false;
    latestCursorRef.current = null;

    void loadInitial();
  }, [loadInitial, room.id]);

  // Incremental catch-up on reconnect or explicit room status change
  useEffect(() => {
    const justJoined = roomJoined && !prevJoinedRef.current;
    prevJoinedRef.current = roomJoined;

    if (!hasLoadedInitialRef.current) {
      return;
    }

    if (!justJoined && historyRefreshToken === 0) {
      return;
    }

    let cancelled = false;
    const catchUp = async () => {
      try {
        const res = await fetchRoomHistoryRequest(
          room.id,
          latestCursorRef.current
            ? { after: latestCursorRef.current, limit: 100 }
            : { limit: HISTORY_PAGE_SIZE },
          room.workspaceId,
          room.projectId
        );
        if (cancelled || res.events.length === 0) {
          return;
        }
        setEvents((prev) => mergeHistoryEvents(prev, res.events));
        if (res.latestCursor) {
          latestCursorRef.current = res.latestCursor;
        }
      } catch {
        // Non-fatal catch-up
      }
    };

    void catchUp();
    return () => {
      cancelled = true;
    };
  }, [
    historyRefreshToken,
    room.id,
    room.projectId,
    room.workspaceId,
    roomJoined,
  ]);

  useEffect(() => {
    if (!socket) {
      return;
    }

    const handleRoomHistoryEvent = (payload: RoomHistorySocketPayload) => {
      if (payload.roomId !== room.id || !payload.event) {
        return;
      }
      if (payload.event.cursor) {
        latestCursorRef.current = payload.event.cursor;
      }
      setEvents((prev) => mergeHistoryEvents(prev, [payload.event]));
    };

    socket.on('room:history', handleRoomHistoryEvent);
    return () => {
      socket.off('room:history', handleRoomHistoryEvent);
    };
  }, [room.id, socket]);

  const handleLoadOlder = async () => {
    if (!nextBeforeCursor || loadingOlder) {
      return;
    }
    setLoadingOlder(true);
    setError(null);
    try {
      const res = await fetchRoomHistoryRequest(
        room.id,
        { limit: HISTORY_PAGE_SIZE, before: nextBeforeCursor },
        room.workspaceId,
        room.projectId
      );
      setEvents((prev) => mergeHistoryEvents(prev, res.events));
      setHasMoreOlder(res.hasMoreOlder);
      setNextBeforeCursor(res.nextBeforeCursor);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to load older session history.'
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  return (
    <GlassCard variant="glass" padding="lg" data-testid="room-history-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-[#22D3EE]" />
          <h2 className="text-base font-semibold text-[#F8FAFC]">
            Session History
          </h2>
          <Badge tone="neutral">{events.length}</Badge>
        </div>

        <Button
          size="sm"
          variant="ghost"
          disabled={loading}
          onClick={() => void loadInitial()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void loadInitial()}>
            Retry
          </Button>
        </div>
      )}

      {loading && events.length === 0 ? (
        <div className="mt-4 flex items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-[#11182A]/60 py-8 text-sm text-[#A1AFC4]">
          <Loader2 className="h-4 w-4 animate-spin text-[#22D3EE]" />
          <span>Loading session history...</span>
        </div>
      ) : events.length === 0 ? (
        <p
          data-testid="room-history-empty"
          className="mt-4 rounded-xl border border-white/[0.08] bg-[#11182A]/60 px-4 py-6 text-center text-sm text-[#718096]"
        >
          No room lifecycle events recorded yet.
        </p>
      ) : (
        <div className="mt-4 space-y-2.5">
          {hasMoreOlder && nextBeforeCursor && (
            <div className="flex justify-center">
              <Button
                size="sm"
                variant="secondary"
                disabled={loadingOlder}
                data-testid="room-history-load-older"
                onClick={() => void handleLoadOlder()}
              >
                {loadingOlder ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowUpCircle className="h-3.5 w-3.5" />
                )}
                {loadingOlder ? 'Loading...' : 'Load older events'}
              </Button>
            </div>
          )}

          <ul
            data-testid="room-history-list"
            className="max-h-[260px] space-y-2 overflow-y-auto pr-1"
          >
            {events.map((event) => {
              const descriptor = describeHistoryEvent(event);
              const EventIcon = descriptor.Icon;
              return (
                <li
                  key={event.id}
                  data-testid="room-history-item"
                  className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#11182A]/75 px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-white/[0.10] bg-white/[0.04] text-[#A1AFC4]">
                      <EventIcon className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <span className="font-medium text-[#F8FAFC]">
                        {event.actorName}
                      </span>{' '}
                      <span className="text-[#A1AFC4]">{descriptor.label}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge tone={descriptor.tone}>{event.eventType}</Badge>
                    <span className="text-[11px] text-[#718096]">
                      {formatEventTime(event.createdAt)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </GlassCard>
  );
};
