export interface TypingParticipant {
  userId: string;
  fullName: string;
  initials: string;
}

interface InternalUserTypingEntry {
  user: TypingParticipant;
  startedAt: string;
  socketTimers: Map<string, NodeJS.Timeout>;
}

export const DEFAULT_TYPING_INACTIVITY_MS = 5000;

export const getConfiguredTypingTimeoutMs = (): number => {
  const raw = process.env.ROOM_TYPING_TIMEOUT_MS;
  if (!raw) {
    return DEFAULT_TYPING_INACTIVITY_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 100 || parsed > 60000) {
    return DEFAULT_TYPING_INACTIVITY_MS;
  }
  return Math.floor(parsed);
};

/**
 * In-memory transient typing state tracker supporting multiple concurrent tabs/sockets per user.
 * Ensures a user remains typing as long as at least one active tab is still typing,
 * deduplicates repeated start events, and clears all timers cleanly on leave/disconnect/close.
 */
export class RoomTypingManager {
  private readonly roomTypers = new Map<string, Map<string, InternalUserTypingEntry>>();

  public startTyping(
    roomId: string,
    socketId: string,
    user: TypingParticipant,
    onInactivityTimeout: (typingUsers: TypingParticipant[]) => void,
    timeoutMs: number = getConfiguredTypingTimeoutMs()
  ): {
    changed: boolean;
    typingUsers: TypingParticipant[];
  } {
    let usersMap = this.roomTypers.get(roomId);
    if (!usersMap) {
      usersMap = new Map<string, InternalUserTypingEntry>();
      this.roomTypers.set(roomId, usersMap);
    }

    let entry = usersMap.get(user.userId);
    const wasTypingBefore = Boolean(entry && entry.socketTimers.size > 0);

    if (!entry) {
      entry = {
        user: { ...user },
        startedAt: new Date().toISOString(),
        socketTimers: new Map<string, NodeJS.Timeout>(),
      };
      usersMap.set(user.userId, entry);
    } else {
      entry.user = { ...user };
      const existingTimer = entry.socketTimers.get(socketId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        entry.socketTimers.delete(socketId);
      }
    }

    const timer = setTimeout(() => {
      const outcome = this.stopTyping(roomId, socketId, user.userId);
      if (outcome.changed) {
        onInactivityTimeout(outcome.typingUsers);
      }
    }, timeoutMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    entry.socketTimers.set(socketId, timer);

    return {
      changed: !wasTypingBefore,
      typingUsers: this.getTypingUsers(roomId),
    };
  }

  public stopTyping(
    roomId: string,
    socketId: string,
    userId: string
  ): {
    changed: boolean;
    typingUsers: TypingParticipant[];
  } {
    const usersMap = this.roomTypers.get(roomId);
    if (!usersMap) {
      return { changed: false, typingUsers: [] };
    }

    const entry = usersMap.get(userId);
    if (!entry) {
      return { changed: false, typingUsers: this.getTypingUsers(roomId) };
    }

    const timer = entry.socketTimers.get(socketId);
    if (!timer) {
      return { changed: false, typingUsers: this.getTypingUsers(roomId) };
    }

    clearTimeout(timer);
    entry.socketTimers.delete(socketId);

    if (entry.socketTimers.size > 0) {
      // Another socket/tab of the same user is still typing; keep user typing state intact
      return { changed: false, typingUsers: this.getTypingUsers(roomId) };
    }

    usersMap.delete(userId);
    if (usersMap.size === 0) {
      this.roomTypers.delete(roomId);
    }

    return {
      changed: true,
      typingUsers: this.getTypingUsers(roomId),
    };
  }

  public removeSocketEverywhere(
    socketId: string,
    userId: string
  ): Array<{ roomId: string; typingUsers: TypingParticipant[] }> {
    const affectedRooms: Array<{ roomId: string; typingUsers: TypingParticipant[] }> = [];
    const roomIds = Array.from(this.roomTypers.keys());

    for (const roomId of roomIds) {
      const outcome = this.stopTyping(roomId, socketId, userId);
      if (outcome.changed) {
        affectedRooms.push({
          roomId,
          typingUsers: outcome.typingUsers,
        });
      }
    }

    return affectedRooms;
  }

  public clearRoom(roomId: string): void {
    const usersMap = this.roomTypers.get(roomId);
    if (!usersMap) {
      return;
    }

    for (const entry of usersMap.values()) {
      for (const timer of entry.socketTimers.values()) {
        clearTimeout(timer);
      }
      entry.socketTimers.clear();
    }

    this.roomTypers.delete(roomId);
  }

  public getTypingUsers(roomId: string): TypingParticipant[] {
    const usersMap = this.roomTypers.get(roomId);
    if (!usersMap) {
      return [];
    }

    return Array.from(usersMap.values())
      .map((entry) => ({ ...entry.user }))
      .sort((a, b) => {
        const entryA = usersMap.get(a.userId);
        const entryB = usersMap.get(b.userId);
        return (entryA?.startedAt ?? '').localeCompare(entryB?.startedAt ?? '');
      });
  }
}

export const roomTypingManager = new RoomTypingManager();
