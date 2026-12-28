import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { Socket } from 'socket.io-client';
import { ApiError, fetchRoomMessagesRequest } from '../../services/api';
import {
  DebuggingRoomSummary,
  MessageErrorPayload,
  RoomChatMessage,
  TypingParticipant,
} from '../../types/room';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { GlassCard } from '../ui/GlassCard';

const MAX_MESSAGE_LENGTH = 2000;
const HISTORY_PAGE_SIZE = 50;
const TYPING_START_THROTTLE_MS = 2000;
const TYPING_STOP_DEBOUNCE_MS = 1800;

interface RoomChatPanelProps {
  room: DebuggingRoomSummary;
  socket: Socket | null;
  roomJoined: boolean;
  connectionState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
  typingUsers?: TypingParticipant[];
  currentUserId: string | null;
  currentUserName?: string | null;
  currentUserInitials?: string | null;
  currentUserAvatarColor?: string | null;
}

const formatTypingSummary = (users: TypingParticipant[]): string | null => {
  if (users.length === 0) {
    return null;
  }
  if (users.length === 1) {
    return `${users[0].fullName} is typing...`;
  }
  if (users.length === 2) {
    return `${users[0].fullName} and ${users[1].fullName} are typing...`;
  }
  return `${users[0].fullName} and ${users.length - 1} others are typing...`;
};

const createClientMessageId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const formatMessageTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const compareMessages = (a: RoomChatMessage, b: RoomChatMessage): number => {
  if (a.pending !== b.pending) {
    return a.pending ? 1 : -1;
  }
  const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (!Number.isNaN(timeDiff) && timeDiff !== 0) {
    return timeDiff;
  }
  return a.id.localeCompare(b.id);
};

const mergeChatMessages = (
  existing: RoomChatMessage[],
  incoming: RoomChatMessage[]
): RoomChatMessage[] => {
  const incomingClientIds = new Set(
    incoming
      .map((item) => item.clientMessageId)
      .filter((cid): cid is string => Boolean(cid))
  );

  const byId = new Map<string, RoomChatMessage>();
  for (const item of existing) {
    if (
      item.pending &&
      item.clientMessageId &&
      incomingClientIds.has(item.clientMessageId)
    ) {
      continue;
    }
    byId.set(item.id, item);
  }

  for (const item of incoming) {
    byId.set(item.id, { ...item, pending: false });
  }

  return Array.from(byId.values()).sort(compareMessages);
};

export const RoomChatPanel: React.FC<RoomChatPanelProps> = ({
  room,
  socket,
  roomJoined,
  connectionState,
  typingUsers = [],
  currentUserId,
  currentUserName,
  currentUserInitials,
  currentUserAvatarColor,
}) => {
  const [messages, setMessages] = useState<RoomChatMessage[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [nextBeforeCursor, setNextBeforeCursor] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const listRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const hasLoadedInitialRef = useRef(false);
  const prevJoinedRef = useRef(false);
  const latestCursorRef = useRef<string | null>(null);
  const submitCooldownRef = useRef(false);
  const pendingDraftsRef = useRef<Map<string, string>>(new Map());
  const isLocallyTypingRef = useRef(false);
  const lastTypingStartSentAtRef = useRef(0);
  const typingStopTimerRef = useRef<number | null>(null);

  const isRoomActive = room.status === 'active';
  const trimmedDraft = draft.trim();
  const isOverLimit = trimmedDraft.length > MAX_MESSAGE_LENGTH;
  const visibleTypingUsers = typingUsers.filter(
    (entry) => entry.userId !== currentUserId
  );
  const typingSummary = isRoomActive
    ? formatTypingSummary(visibleTypingUsers)
    : null;
  const canSubmit =
    isRoomActive &&
    roomJoined &&
    connectionState === 'connected' &&
    trimmedDraft.length > 0 &&
    !isOverLimit;

  const liveContextRef = useRef({
    isRoomActive,
    roomId: room.id,
    roomJoined,
    socket,
  });
  liveContextRef.current = {
    isRoomActive,
    roomId: room.id,
    roomJoined,
    socket,
  };

  const clearLocalTypingState = useCallback((emitStopEvent: boolean) => {
    if (typingStopTimerRef.current !== null) {
      window.clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }

    const wasTyping = isLocallyTypingRef.current;
    isLocallyTypingRef.current = false;
    lastTypingStartSentAtRef.current = 0;

    const ctx = liveContextRef.current;
    if (
      emitStopEvent &&
      wasTyping &&
      ctx.socket &&
      ctx.socket.connected &&
      ctx.roomJoined &&
      ctx.isRoomActive
    ) {
      ctx.socket.emit('typing:stop', { roomId: ctx.roomId });
    }
  }, []);

  useEffect(() => {
    if (!isRoomActive || !roomJoined || connectionState !== 'connected') {
      clearLocalTypingState(false);
    }
  }, [clearLocalTypingState, connectionState, isRoomActive, roomJoined]);

  useEffect(() => {
    return () => {
      clearLocalTypingState(true);
    };
  }, [clearLocalTypingState]);

  const scrollToBottom = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }, []);

  const loadInitialHistory = useCallback(async () => {
    setLoadingHistory(true);
    setHistoryError(null);

    try {
      const res = await fetchRoomMessagesRequest(
        room.id,
        { limit: HISTORY_PAGE_SIZE },
        room.workspaceId,
        room.projectId
      );

      setMessages((prev) => mergeChatMessages(prev, res.messages));
      setHasMoreOlder(res.hasMoreOlder);
      setNextBeforeCursor(res.nextBeforeCursor);
      if (res.latestCursor) {
        latestCursorRef.current = res.latestCursor;
      }
      hasLoadedInitialRef.current = true;
      nearBottomRef.current = true;
      scrollToBottom();
    } catch (err) {
      setHistoryError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load chat message history.'
      );
    } finally {
      setLoadingHistory(false);
    }
  }, [room.id, room.projectId, room.workspaceId, scrollToBottom]);

  useEffect(() => {
    setMessages([]);
    setHasMoreOlder(false);
    setNextBeforeCursor(null);
    setHistoryError(null);
    setChatError(null);
    hasLoadedInitialRef.current = false;
    prevJoinedRef.current = false;
    latestCursorRef.current = null;
    pendingDraftsRef.current.clear();

    void loadInitialHistory();
  }, [loadInitialHistory, room.id]);

  // Catch up any messages sent while socket was disconnected before rejoin
  useEffect(() => {
    const justJoined = roomJoined && !prevJoinedRef.current;
    prevJoinedRef.current = roomJoined;

    if (!justJoined || !hasLoadedInitialRef.current) {
      return;
    }

    let cancelled = false;
    const syncMissedMessages = async () => {
      try {
        const res = await fetchRoomMessagesRequest(
          room.id,
          latestCursorRef.current
            ? { after: latestCursorRef.current, limit: 100 }
            : { limit: HISTORY_PAGE_SIZE },
          room.workspaceId,
          room.projectId
        );

        if (cancelled || res.messages.length === 0) {
          return;
        }

        setMessages((prev) => mergeChatMessages(prev, res.messages));
        if (res.latestCursor) {
          latestCursorRef.current = res.latestCursor;
        }
        if (nearBottomRef.current) {
          scrollToBottom();
        }
      } catch {
        // Non-fatal catch-up error; user can still click retry/reload
      }
    };

    void syncMissedMessages();

    return () => {
      cancelled = true;
    };
  }, [room.id, room.projectId, room.workspaceId, roomJoined, scrollToBottom]);

  useEffect(() => {
    if (!socket) {
      return;
    }

    const handleMessageNew = (payload: RoomChatMessage) => {
      if (payload.roomId !== room.id) {
        return;
      }

      if (payload.clientMessageId) {
        pendingDraftsRef.current.delete(payload.clientMessageId);
      }

      if (payload.cursor) {
        latestCursorRef.current = payload.cursor;
      }

      const wasOwnMessage =
        Boolean(currentUserId) && payload.senderId === currentUserId;

      setMessages((prev) => mergeChatMessages(prev, [payload]));
      setChatError(null);

      if (nearBottomRef.current || wasOwnMessage) {
        nearBottomRef.current = true;
        scrollToBottom();
      }
    };

    const handleMessageError = (payload: MessageErrorPayload) => {
      if (payload.roomId && payload.roomId !== room.id) {
        return;
      }

      if (payload.clientMessageId) {
        const failedClientId = payload.clientMessageId;
        const failedText = pendingDraftsRef.current.get(failedClientId);
        pendingDraftsRef.current.delete(failedClientId);

        setMessages((prev) =>
          prev.filter(
            (item) => !(item.pending && item.clientMessageId === failedClientId)
          )
        );

        if (failedText) {
          setDraft((current) => (current.trim().length === 0 ? failedText : current));
        }
      }

      setChatError(payload.message || 'Unable to send message.');
    };

    socket.on('message:new', handleMessageNew);
    socket.on('message:error', handleMessageError);

    return () => {
      socket.off('message:new', handleMessageNew);
      socket.off('message:error', handleMessageError);
    };
  }, [currentUserId, room.id, scrollToBottom, socket]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    nearBottomRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  };

  const handleLoadOlder = async () => {
    if (!nextBeforeCursor || loadingOlder) {
      return;
    }

    const el = listRef.current;
    const prevScrollHeight = el ? el.scrollHeight : 0;

    setLoadingOlder(true);
    setHistoryError(null);

    try {
      const res = await fetchRoomMessagesRequest(
        room.id,
        { limit: HISTORY_PAGE_SIZE, before: nextBeforeCursor },
        room.workspaceId,
        room.projectId
      );

      setMessages((prev) => mergeChatMessages(prev, res.messages));
      setHasMoreOlder(res.hasMoreOlder);
      setNextBeforeCursor(res.nextBeforeCursor);

      requestAnimationFrame(() => {
        if (el) {
          el.scrollTop += el.scrollHeight - prevScrollHeight;
        }
      });
    } catch (err) {
      setHistoryError(
        err instanceof ApiError
          ? err.message
          : 'Failed to load older messages.'
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleDraftChange = (nextValue: string) => {
    setDraft(nextValue);

    if (!socket || !socket.connected || !roomJoined || !isRoomActive) {
      clearLocalTypingState(false);
      return;
    }

    if (nextValue.trim().length === 0) {
      clearLocalTypingState(true);
      return;
    }

    const now = Date.now();
    if (
      !isLocallyTypingRef.current ||
      now - lastTypingStartSentAtRef.current >= TYPING_START_THROTTLE_MS
    ) {
      isLocallyTypingRef.current = true;
      lastTypingStartSentAtRef.current = now;
      socket.emit('typing:start', { roomId: room.id });
    }

    if (typingStopTimerRef.current !== null) {
      window.clearTimeout(typingStopTimerRef.current);
    }
    typingStopTimerRef.current = window.setTimeout(() => {
      clearLocalTypingState(true);
    }, TYPING_STOP_DEBOUNCE_MS);
  };

  const submitMessage = () => {
    if (!canSubmit || !socket || submitCooldownRef.current) {
      return;
    }

    clearLocalTypingState(true);

    submitCooldownRef.current = true;
    setTimeout(() => {
      submitCooldownRef.current = false;
    }, 120);

    const contentToSend = trimmedDraft;
    const clientMessageId = createClientMessageId();
    pendingDraftsRef.current.set(clientMessageId, contentToSend);

    const optimisticMessage: RoomChatMessage = {
      id: `pending:${clientMessageId}`,
      roomId: room.id,
      senderId: currentUserId,
      senderName: currentUserName || 'You',
      senderInitials: currentUserInitials || 'YO',
      senderAvatarColor: currentUserAvatarColor ?? null,
      content: contentToSend,
      clientMessageId,
      createdAt: new Date().toISOString(),
      pending: true,
    };

    setChatError(null);
    setDraft('');
    nearBottomRef.current = true;
    setMessages((prev) => [...prev, optimisticMessage]);
    scrollToBottom();

    socket.emit('message:send', {
      roomId: room.id,
      content: contentToSend,
      clientMessageId,
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      submitMessage();
    }
  };

  return (
    <GlassCard variant="glass" padding="lg" data-testid="room-chat-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-[#8B5CF6]" />
          <h2 className="text-base font-semibold text-[#F8FAFC]">
            Room Chat
          </h2>
          <Badge tone={isRoomActive ? 'violet' : 'neutral'}>
            {isRoomActive ? 'Live' : 'Read-only'}
          </Badge>
        </div>

        <span className="text-xs text-[#718096]">
          {isRoomActive
            ? roomJoined
              ? 'Persistent real-time messages'
              : 'Waiting to join room...'
            : 'Room closed — history preserved'}
        </span>
      </div>

      {historyError && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{historyError}</span>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void loadInitialHistory()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      )}

      {chatError && (
        <div
          role="alert"
          data-testid="room-chat-error"
          className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#F87171]"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{chatError}</span>
          </div>
          <button
            type="button"
            onClick={() => setChatError(null)}
            className="text-[#F87171]/80 hover:text-[#F87171]"
            aria-label="Dismiss chat error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div
        ref={listRef}
        onScroll={handleScroll}
        data-testid="room-chat-messages"
        className="mt-4 flex h-[380px] flex-col gap-3 overflow-y-auto rounded-xl border border-white/[0.10] bg-[#0B1020]/75 p-4"
      >
        {hasMoreOlder && nextBeforeCursor && (
          <div className="flex justify-center pb-1">
            <Button
              size="sm"
              variant="secondary"
              data-testid="room-chat-load-older"
              disabled={loadingOlder}
              onClick={() => void handleLoadOlder()}
            >
              {loadingOlder ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowUpCircle className="h-3.5 w-3.5" />
              )}
              {loadingOlder ? 'Loading older...' : 'Load older messages'}
            </Button>
          </div>
        )}

        {loadingHistory && messages.length === 0 ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[#A1AFC4]">
            <Loader2 className="h-4 w-4 animate-spin text-[#8B5CF6]" />
            <span>Loading chat history...</span>
          </div>
        ) : messages.length === 0 ? (
          <div
            data-testid="room-chat-empty"
            className="flex flex-1 flex-col items-center justify-center text-center text-sm text-[#718096]"
          >
            <MessageSquare className="mb-2 h-6 w-6 text-[#8B5CF6]/50" />
            <p className="text-[#A1AFC4]">No messages in this room yet.</p>
            <p className="mt-1 text-xs text-[#718096]">
              Share reproduction findings, logs, or hypotheses below.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isOwn = Boolean(currentUserId) && msg.senderId === currentUserId;
            return (
              <div
                key={msg.id}
                data-testid="room-chat-message-item"
                className={`flex gap-2.5 ${isOwn ? 'flex-row-reverse' : 'flex-row'}`}
              >
                <div
                  className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/15 text-xs font-semibold text-[#F8FAFC]"
                  style={{
                    backgroundColor:
                      msg.senderAvatarColor || 'rgba(139, 92, 246, 0.25)',
                  }}
                >
                  {msg.senderInitials}
                </div>

                <div
                  className={`flex max-w-[82%] flex-col ${
                    isOwn ? 'items-end' : 'items-start'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-2 text-[11px] text-[#718096]">
                    <span className="font-medium text-[#A1AFC4]">
                      {isOwn ? 'You' : msg.senderName}
                    </span>
                    <span>{formatMessageTime(msg.createdAt)}</span>
                    {msg.pending && (
                      <span className="text-[#22D3EE]">Sending...</span>
                    )}
                  </div>

                  <div
                    className={`rounded-2xl border px-3.5 py-2.5 text-sm leading-relaxed text-[#F8FAFC] whitespace-pre-wrap break-words ${
                      isOwn
                        ? 'border-[#8B5CF6]/40 bg-[#8B5CF6]/15'
                        : 'border-white/[0.10] bg-[#151E33]/95'
                    } ${msg.pending ? 'opacity-70' : ''}`}
                  >
                    {msg.content}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {isRoomActive && (
        <div
          aria-live="polite"
          className="mt-2.5 flex min-h-[20px] items-center px-1"
        >
          {typingSummary && (
            <div
              data-testid="room-typing-indicator"
              className="inline-flex items-center gap-2 text-xs text-[#C4B5FD]"
            >
              <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#8B5CF6]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#3B82F6]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#22D3EE]" />
              </span>
              <span>{typingSummary}</span>
            </div>
          )}
        </div>
      )}

      {isRoomActive ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitMessage();
          }}
          className="mt-1.5 space-y-2"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <textarea
                rows={2}
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={!roomJoined || connectionState !== 'connected'}
                placeholder={
                  roomJoined && connectionState === 'connected'
                    ? 'Message the debugging room... (Enter to send, Shift+Enter for new line)'
                    : 'Connecting to room chat...'
                }
                aria-label="Debugging room chat message"
                data-testid="room-chat-input"
                className="w-full resize-none rounded-xl border border-white/[0.12] bg-[#11182A]/90 px-3.5 py-2.5 text-sm text-[#F8FAFC] placeholder:text-[#718096] focus:border-[#8B5CF6]/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              disabled={!canSubmit}
              data-testid="room-chat-send-btn"
              className="sm:h-[62px] sm:px-5"
            >
              <Send className="h-4 w-4" />
              Send
            </Button>
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="text-[#718096]">
              Press Enter to send, Shift+Enter for a newline
            </span>
            <span
              className={
                isOverLimit
                  ? 'font-medium text-[#F87171]'
                  : trimmedDraft.length > MAX_MESSAGE_LENGTH * 0.9
                    ? 'text-[#FBBF24]'
                    : 'text-[#718096]'
              }
            >
              {trimmedDraft.length} / {MAX_MESSAGE_LENGTH}
            </span>
          </div>
        </form>
      ) : (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#11182A]/70 px-3.5 py-2.5 text-xs text-[#A1AFC4]">
          <Lock className="h-3.5 w-3.5 text-[#718096]" />
          <span>
            This debugging room is closed. Chat history remains available in read-only mode.
          </span>
        </div>
      )}
    </GlassCard>
  );
};
