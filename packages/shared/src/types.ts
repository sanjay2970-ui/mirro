export type ObjectType = 'sticky' | 'rect' | 'ellipse' | 'text' | 'connector' | 'frame';

export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';

export interface BoardObject {
  id: string;
  type: ObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color?: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  fontSize?: number;
  zIndex?: number;
  fromId?: string;
  toId?: string;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  locked?: boolean;
  rotation?: number;
  createdBy?: string;
  updatedBy?: string;
  createdAt?: number;
  updatedAt?: number;
  aiJobId?: string;
  meta?: Record<string, unknown>;
}

export interface EvalObjectDTO {
  id: string;
  type: ObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color?: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  fontSize?: number;
  zIndex?: number;
  fromId?: string;
  toId?: string;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  updatedBy?: string;
  updatedAt?: number;
}

export interface User {
  id: string;
  email: string;
  name: string;
  avatarColor: string;
  createdAt: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  role: Role;
  boardCount?: number;
  memberCount?: number;
  createdAt: string;
}

export interface Board {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  role: Role;
  isEval: boolean;
  objectCount?: number;
  updatedAt: string;
  createdAt: string;
}

export interface BoardMember {
  userId: string;
  email: string;
  name: string;
  avatarColor: string;
  role: Role;
  addedAt: string;
}

export interface ShareLink {
  id: string;
  boardId: string;
  token: string;
  permission: Exclude<Role, 'owner'>;
  label: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CommentReply {
  id: string;
  commentId: string;
  authorId: string;
  authorName: string;
  authorColor: string;
  body: string;
  mentions: string[];
  createdAt: string;
}

export interface CommentThread {
  id: string;
  boardId: string;
  objectId: string | null;
  authorId: string;
  authorName: string;
  authorColor: string;
  body: string;
  mentions: string[];
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: string | null;
  isAi: boolean;
  replies: CommentReply[];
  createdAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  userId: string;
  boardId: string;
  boardTitle?: string;
  commentId: string | null;
  type: 'mention' | 'reply' | 'ai_complete' | 'share';
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface BoardVersion {
  id: string;
  boardId: string;
  label: string;
  authorId: string | null;
  authorName: string;
  objectCount: number;
  byteSize: number;
  seq: number;
  createdAt: string;
}

export type AIJobType = 'cluster' | 'diagram' | 'summary' | 'critique';
export type AIJobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface AIOperation {
  kind: 'create' | 'patch' | 'delete';
  id: string;
  object?: BoardObject;
  patch?: Partial<BoardObject>;
}

export interface AIOperationInverse {
  jobId: string;
  createdIds: string[];
  previousObjects: Array<{ id: string; snapshot: BoardObject }>;
  deletedObjects: BoardObject[];
}

export interface AIJob {
  id: string;
  boardId: string;
  type: AIJobType;
  status: AIJobStatus;
  progress: number;
  statusMessage: string;
  provider: string;
  prompt: string;
  selectedObjectIds: string[];
  initiatingUserId: string;
  initiatingUserName?: string;
  resultSummary: string | null;
  operations: AIOperation[];
  inverse: AIOperationInverse | null;
  undoneAt: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PresenceCursor {
  userId: string;
  name: string;
  color: string;
  role: Role;
  x: number;
  y: number;
  viewport?: { x: number; y: number; w: number; h: number };
  selectedIds?: string[];
  lastSeen: number;
}

export type TemplateId = 'retrospective' | 'user_journey' | 'system_design' | 'blank';
