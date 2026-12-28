import { ProjectRole } from './project';

export type DebuggingRoomStatus = 'active' | 'closed';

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

export interface DebuggingRoomSummary {
  id: string;
  workspaceId: string;
  projectId: string;
  projectName: string;
  bugReportId: string;
  bugIssueKey: string;
  bugTitle: string;
  bugStatus: string;
  bugSeverity: string;
  status: DebuggingRoomStatus;
  createdBy: string | null;
  createdByName: string | null;
  closedBy: string | null;
  closedAt: string | null;
  participantCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface BugRoomLookupResponse {
  status: 'success';
  room: DebuggingRoomSummary | null;
  participants: RoomParticipant[];
}

export interface RoomDetailResponse {
  status: 'success';
  room: DebuggingRoomSummary;
  participants: RoomParticipant[];
}

export interface CloseRoomResponse {
  status: 'success';
  room: DebuggingRoomSummary;
  message: string;
}

export interface TypingParticipant {
  userId: string;
  fullName: string;
  initials: string;
}

export interface RoomJoinedPayload {
  roomId: string;
  room: DebuggingRoomSummary;
  participant: RoomParticipant;
  participants: RoomParticipant[];
  typingUsers?: TypingParticipant[];
}

export interface TypingUpdatePayload {
  roomId: string;
  event: 'started' | 'stopped' | 'timeout';
  userId: string;
  typingUsers: TypingParticipant[];
}

export interface RoomLeftPayload {
  roomId: string;
  wasInRoom: boolean;
}

export interface RoomPresencePayload {
  roomId: string;
  event: 'joined' | 'left' | 'sync' | 'closed';
  userId: string;
  participant?: RoomParticipant;
  participants: RoomParticipant[];
}

export interface RoomErrorPayload {
  code: string;
  roomId?: string;
  message: string;
}

export interface RoomChatMessage {
  id: string;
  roomId: string;
  senderId: string | null;
  senderName: string;
  senderInitials: string;
  senderAvatarColor: string | null;
  content: string;
  clientMessageId: string | null;
  createdAt: string;
  cursor?: string;
  pending?: boolean;
}

export interface RoomMessagesResponse {
  status: 'success';
  messages: RoomChatMessage[];
  nextBeforeCursor: string | null;
  latestCursor: string | null;
  hasMoreOlder: boolean;
}

export interface MessageErrorPayload {
  code: string;
  roomId?: string;
  clientMessageId?: string;
  message: string;
}

export type RoomHistoryEventType =
  | 'room_created'
  | 'participant_joined'
  | 'participant_left'
  | 'room_closed'
  | 'session_ended';

export interface RoomHistoryEvent {
  id: string;
  roomId: string;
  actorId: string | null;
  actorName: string;
  actorInitials: string;
  actorAvatarColor: string | null;
  eventType: RoomHistoryEventType;
  metadata: Record<string, unknown>;
  createdAt: string;
  cursor?: string;
}

export interface RoomHistoryResponse {
  status: 'success';
  events: RoomHistoryEvent[];
  nextBeforeCursor: string | null;
  latestCursor: string | null;
  hasMoreOlder: boolean;
}

export interface RoomHistorySocketPayload {
  roomId: string;
  event: RoomHistoryEvent;
}
