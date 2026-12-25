import type {
  AIJob,
  AIJobType,
  Board,
  BoardMember,
  BoardVersion,
  CommentReply,
  CommentThread,
  NotificationItem,
  Role,
  ShareLink,
  TemplateId,
  User,
  Workspace,
} from '@mirro/shared';

const envApi = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '');
const envWs = (import.meta.env.VITE_WS_URL as string | undefined)?.replace(/\/+$/, '');

export function getApiBase(): string {
  if (envApi) return envApi;
  if (typeof window !== 'undefined') {
    const { protocol, hostname, port } = window.location;
    if (port === '5173') return `${protocol}//${hostname}:3001`;
    return window.location.origin;
  }
  return 'http://localhost:3001';
}

import { resolveAuthToken as resolveTokenHelper, TOKEN_STORAGE_KEY } from './authToken';

export function resolveAuthToken(
  tokenOverride?: string | null,
  shareToken?: string | null,
): string | null {
  return resolveTokenHelper(tokenOverride, shareToken, getStoredToken);
}

export function getWsUrl(boardId: string, token?: string | null, shareToken?: string | null): string {
  const base = envWs
    ? envWs.endsWith('/ws')
      ? envWs
      : `${envWs}/ws`
    : (() => {
        const api = getApiBase();
        const wsProto = api.startsWith('https') ? 'wss' : 'ws';
        return api.replace(/^https?/, wsProto) + '/ws';
      })();
  const params = new URLSearchParams({ boardId });
  const effectiveToken = resolveAuthToken(token, shareToken);
  if (effectiveToken) params.set('token', effectiveToken);
  if (shareToken) params.set('shareToken', shareToken);
  return `${base}?${params.toString()}`;
}

const USER_STORAGE_KEY = 'mirro_auth_user';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredAuth(token: string, user: User): void {
  try {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // ignore storage errors
  }
}

export function clearStoredAuth(): void {
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(USER_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function getStoredUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(
  path: string,
  options: RequestInit & { token?: string | null; shareToken?: string | null; skipAuth?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const token = options.skipAuth ? null : resolveAuthToken(options.token, options.shareToken);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (options.shareToken) {
    headers['X-Share-Token'] = options.shareToken;
  }

  const res = await fetch(`${getApiBase()}${path}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore non-json
    }
    throw new ApiError(res.status, msg);
  }

  return (await res.json()) as T;
}

export const api = {
  health: () => request<{ status: string; evalMode: boolean; db: string; bus: string; aiProvider: string }>('/health'),

  register: (email: string, password: string, name: string) =>
    request<{ token: string; user: User; defaultWorkspace: Workspace; starterBoardId: string }>(
      '/api/auth/register',
      { method: 'POST', body: JSON.stringify({ email, password, name }), skipAuth: true },
    ),

  login: (email: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
      skipAuth: true,
    }),

  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  me: () => request<{ user: User }>('/api/auth/me'),

  listWorkspaces: () => request<{ workspaces: Workspace[] }>('/api/workspaces'),
  createWorkspace: (name: string) =>
    request<{ workspace: Workspace }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  listBoards: (workspaceId?: string) =>
    request<{ boards: Board[] }>(
      workspaceId ? `/api/boards?workspaceId=${encodeURIComponent(workspaceId)}` : '/api/boards',
    ),

  createBoard: (workspaceId: string, title: string, description: string, template: TemplateId) =>
    request<{ board: Board }>('/api/boards', {
      method: 'POST',
      body: JSON.stringify({ workspaceId, title, description, template }),
    }),

  getBoard: (boardId: string, token?: string | null, shareToken?: string | null) =>
    request<{
      board: Board;
      role: Role;
      currentUser: { id: string; name: string; email: string; color: string; viaShareLink: boolean };
      members: BoardMember[];
      shareLinks: ShareLink[];
    }>(`/api/boards/${encodeURIComponent(boardId)}`, { token, shareToken }),

  updateBoard: (boardId: string, patch: { title?: string; description?: string }, token?: string | null) =>
    request<{ board: Board }>(`/api/boards/${encodeURIComponent(boardId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
      token,
    }),

  deleteBoard: (boardId: string) =>
    request<{ deleted: boolean }>(`/api/boards/${encodeURIComponent(boardId)}`, { method: 'DELETE' }),

  addMember: (boardId: string, email: string, role: Role, token?: string | null) =>
    request<{ members: BoardMember[] }>(`/api/boards/${encodeURIComponent(boardId)}/members`, {
      method: 'POST',
      body: JSON.stringify({ email, role }),
      token,
    }),

  removeMember: (boardId: string, userId: string, token?: string | null) =>
    request<{ members: BoardMember[] }>(
      `/api/boards/${encodeURIComponent(boardId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE', token },
    ),

  createShareLink: (
    boardId: string,
    permission: Exclude<Role, 'owner'>,
    label: string,
    expiresInHours: number | null,
    token?: string | null,
  ) =>
    request<{ shareLink: ShareLink }>(`/api/boards/${encodeURIComponent(boardId)}/share-links`, {
      method: 'POST',
      body: JSON.stringify({ permission, label, expiresInHours }),
      token,
    }),

  revokeShareLink: (boardId: string, linkId: string, token?: string | null) =>
    request<{ revoked: boolean }>(
      `/api/boards/${encodeURIComponent(boardId)}/share-links/${encodeURIComponent(linkId)}`,
      { method: 'DELETE', token },
    ),

  insertTemplate: (
    boardId: string,
    template: TemplateId,
    offsetX: number,
    offsetY: number,
    token?: string | null,
    shareToken?: string | null,
  ) =>
    request<{ inserted: number }>(`/api/boards/${encodeURIComponent(boardId)}/template`, {
      method: 'POST',
      body: JSON.stringify({ template, offsetX, offsetY }),
      token,
      shareToken,
    }),

  listVersions: (boardId: string, token?: string | null, shareToken?: string | null) =>
    request<{ versions: BoardVersion[] }>(`/api/boards/${encodeURIComponent(boardId)}/versions`, {
      token,
      shareToken,
    }),

  createVersion: (boardId: string, label: string, token?: string | null, shareToken?: string | null) =>
    request<{ version: BoardVersion }>(`/api/boards/${encodeURIComponent(boardId)}/versions`, {
      method: 'POST',
      body: JSON.stringify({ label }),
      token,
      shareToken,
    }),

  restoreVersion: (boardId: string, versionId: string, token?: string | null, shareToken?: string | null) =>
    request<{ restoredVersion: BoardVersion; checkpointVersion: BoardVersion }>(
      `/api/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: 'POST', token, shareToken },
    ),

  listComments: (boardId: string, token?: string | null, shareToken?: string | null) =>
    request<{ comments: CommentThread[] }>(`/api/boards/${encodeURIComponent(boardId)}/comments`, {
      token,
      shareToken,
    }),

  createComment: (
    boardId: string,
    objectId: string | null,
    body: string,
    token?: string | null,
    shareToken?: string | null,
  ) =>
    request<{ comment: CommentThread }>(`/api/boards/${encodeURIComponent(boardId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ objectId, body }),
      token,
      shareToken,
    }),

  replyComment: (
    boardId: string,
    commentId: string,
    body: string,
    token?: string | null,
    shareToken?: string | null,
  ) =>
    request<{ reply: CommentReply }>(
      `/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(commentId)}/replies`,
      { method: 'POST', body: JSON.stringify({ body }), token, shareToken },
    ),

  resolveComment: (
    boardId: string,
    commentId: string,
    resolved: boolean,
    token?: string | null,
    shareToken?: string | null,
  ) =>
    request<{ ok: boolean }>(
      `/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'PATCH', body: JSON.stringify({ resolved }), token, shareToken },
    ),

  listNotifications: () =>
    request<{ items: NotificationItem[]; unreadCount: number }>('/api/notifications'),

  markNotificationsRead: (id?: string) =>
    request<{ ok: boolean }>('/api/notifications/read', {
      method: 'POST',
      body: JSON.stringify(id ? { id } : {}),
    }),

  listAiJobs: (boardId: string, token?: string | null, shareToken?: string | null) =>
    request<{ jobs: AIJob[] }>(`/api/boards/${encodeURIComponent(boardId)}/ai/jobs`, {
      token,
      shareToken,
    }),

  createAiJob: (
    boardId: string,
    type: AIJobType,
    prompt: string,
    selectedObjectIds: string[],
    token?: string | null,
    shareToken?: string | null,
  ) =>
    request<{ job: AIJob }>(`/api/boards/${encodeURIComponent(boardId)}/ai/jobs`, {
      method: 'POST',
      body: JSON.stringify({ type, prompt, selectedObjectIds }),
      token,
      shareToken,
    }),

  undoAiJob: (boardId: string, jobId: string, token?: string | null, shareToken?: string | null) =>
    request<{ ok: boolean; undoneAt: string }>(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/undo`,
      { method: 'POST', token, shareToken },
    ),

  createEvalSession: () =>
    request<{
      board_id: string;
      owner_token: string;
      editor_token: string;
      commenter_token: string;
      viewer_token: string;
    }>('/api/eval/session', { method: 'POST', skipAuth: true }),
};
