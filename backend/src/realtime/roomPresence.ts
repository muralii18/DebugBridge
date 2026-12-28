import { ProjectRole } from '../middleware/authorize';

export interface RoomParticipant {
  userId: string;
  fullName: string;
  email: string;
  initials: string;
  avatarColor: string | null;
  role: ProjectRole;
  connectionCount: number;
  joinedAt: string;
}

interface InternalParticipantEntry {
  participant: Omit<RoomParticipant, 'connectionCount'>;
  sockets: Set<string>;
}

/**
 * In-memory transient presence tracker supporting multiple concurrent tabs/sockets per user.
 * Keeps live online state decoupled from permanent PostgreSQL records.
 */
export class RoomPresenceManager {
  private readonly roomUsers = new Map<string, Map<string, InternalParticipantEntry>>();
  private readonly socketRooms = new Map<string, Set<string>>();

  public addConnection(
    roomId: string,
    socketId: string,
    participant: Omit<RoomParticipant, 'connectionCount' | 'joinedAt'>
  ): {
    userAdded: boolean;
    alreadyConnectedOnSocket: boolean;
    participant: RoomParticipant;
    participants: RoomParticipant[];
  } {
    let usersMap = this.roomUsers.get(roomId);
    if (!usersMap) {
      usersMap = new Map<string, InternalParticipantEntry>();
      this.roomUsers.set(roomId, usersMap);
    }

    let entry = usersMap.get(participant.userId);
    let userAdded = false;

    if (!entry) {
      entry = {
        participant: {
          ...participant,
          joinedAt: new Date().toISOString(),
        },
        sockets: new Set<string>(),
      };
      usersMap.set(participant.userId, entry);
      userAdded = true;
    } else {
      // Keep role/profile current if updated between reconnections
      entry.participant = {
        ...entry.participant,
        fullName: participant.fullName,
        email: participant.email,
        initials: participant.initials,
        avatarColor: participant.avatarColor,
        role: participant.role,
      };
    }

    const alreadyConnectedOnSocket = entry.sockets.has(socketId);
    entry.sockets.add(socketId);

    let roomsSet = this.socketRooms.get(socketId);
    if (!roomsSet) {
      roomsSet = new Set<string>();
      this.socketRooms.set(socketId, roomsSet);
    }
    roomsSet.add(roomId);

    const participants = this.getParticipants(roomId);
    const current = participants.find((p) => p.userId === participant.userId)!;

    return {
      userAdded,
      alreadyConnectedOnSocket,
      participant: current,
      participants,
    };
  }

  public removeConnectionFromRoom(
    roomId: string,
    socketId: string,
    userId: string
  ): {
    wasInRoom: boolean;
    userRemoved: boolean;
    participants: RoomParticipant[];
  } {
    const roomsSet = this.socketRooms.get(socketId);
    if (roomsSet) {
      roomsSet.delete(roomId);
      if (roomsSet.size === 0) {
        this.socketRooms.delete(socketId);
      }
    }

    const usersMap = this.roomUsers.get(roomId);
    if (!usersMap) {
      return { wasInRoom: false, userRemoved: false, participants: [] };
    }

    const entry = usersMap.get(userId);
    if (!entry || !entry.sockets.has(socketId)) {
      return {
        wasInRoom: false,
        userRemoved: false,
        participants: this.getParticipants(roomId),
      };
    }

    entry.sockets.delete(socketId);
    let userRemoved = false;

    if (entry.sockets.size === 0) {
      usersMap.delete(userId);
      userRemoved = true;
      if (usersMap.size === 0) {
        this.roomUsers.delete(roomId);
      }
    }

    return {
      wasInRoom: true,
      userRemoved,
      participants: this.getParticipants(roomId),
    };
  }

  public removeSocketEverywhere(
    socketId: string,
    userId: string
  ): Array<{
    roomId: string;
    userRemoved: boolean;
    participants: RoomParticipant[];
  }> {
    const roomsSet = this.socketRooms.get(socketId);
    if (!roomsSet || roomsSet.size === 0) {
      return [];
    }

    const affectedRoomIds = Array.from(roomsSet);
    const updates: Array<{
      roomId: string;
      userRemoved: boolean;
      participants: RoomParticipant[];
    }> = [];

    for (const roomId of affectedRoomIds) {
      const outcome = this.removeConnectionFromRoom(roomId, socketId, userId);
      if (outcome.wasInRoom) {
        updates.push({
          roomId,
          userRemoved: outcome.userRemoved,
          participants: outcome.participants,
        });
      }
    }

    return updates;
  }

  public clearRoom(roomId: string): void {
    const usersMap = this.roomUsers.get(roomId);
    if (!usersMap) {
      return;
    }

    for (const entry of usersMap.values()) {
      for (const socketId of entry.sockets) {
        const roomsSet = this.socketRooms.get(socketId);
        if (roomsSet) {
          roomsSet.delete(roomId);
          if (roomsSet.size === 0) {
            this.socketRooms.delete(socketId);
          }
        }
      }
    }

    this.roomUsers.delete(roomId);
  }

  public getParticipants(roomId: string): RoomParticipant[] {
    const usersMap = this.roomUsers.get(roomId);
    if (!usersMap) {
      return [];
    }

    return Array.from(usersMap.values())
      .map((entry) => ({
        ...entry.participant,
        connectionCount: entry.sockets.size,
      }))
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));
  }
}

export const roomPresenceManager = new RoomPresenceManager();
