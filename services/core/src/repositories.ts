import {
  ROLE_RANK,
  type AIJob,
  type AIJobStatus,
  type AIJobType,
  type AIOperation,
  type AIOperationInverse,
  type Board,
  type BoardMember,
  type CommentReply,
  type CommentThread,
  type NotificationItem,
  type Role,
  type ShareLink,
  type User,
  type Workspace,
} from '@mirro/shared';
import { newId, newShareToken, pickAvatarColor, type TokenPayload } from './auth.js';
import type { DbClient } from './db.js';

export interface AccessContext {
  boardId: string;
  role: Role;
  userId: string;
  userName: string;
  userColor: string;
  userEmail: string;
  viaShareLink?: boolean;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'workspace'
  );
}

export function extractMentions(text: string): string[] {
  const matches = text.matchAll(/@([A-Za-z0-9._-]{2,40})/g);
  const unique = new Set<string>();
  for (const m of matches) {
    unique.add(m[1].toLowerCase());
  }
  return Array.from(unique);
}

export class MirroRepository {
  constructor(private db: DbClient) {}

  // ==================== USERS & SESSIONS ====================

  async createUser(email: string, name: string, passwordHash: string): Promise<User> {
    const id = newId('usr');
    const normalizedEmail = email.trim().toLowerCase();
    const avatarColor = pickAvatarColor(normalizedEmail);
    const res = await this.db.query<{
      id: string;
      email: string;
      name: string;
      avatar_color: string;
      created_at: string;
    }>(
      `INSERT INTO users (id, email, name, password_hash, avatar_color)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, email, name, avatar_color, created_at`,
      [id, normalizedEmail, name.trim(), passwordHash, avatarColor],
    );
    const r = res.rows[0];
    return {
      id: r.id,
      email: r.email,
      name: r.name,
      avatarColor: r.avatar_color,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async findUserByEmail(email: string): Promise<(User & { passwordHash: string }) | null> {
    const res = await this.db.query<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      avatar_color: string;
      created_at: string;
    }>(
      `SELECT id, email, name, password_hash, avatar_color, created_at
       FROM users WHERE email = $1`,
      [email.trim().toLowerCase()],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      email: r.email,
      name: r.name,
      passwordHash: r.password_hash,
      avatarColor: r.avatar_color,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async findUserById(id: string): Promise<User | null> {
    const res = await this.db.query<{
      id: string;
      email: string;
      name: string;
      avatar_color: string;
      created_at: string;
    }>(
      `SELECT id, email, name, avatar_color, created_at FROM users WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      email: r.email,
      name: r.name,
      avatarColor: r.avatar_color,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async createSession(userId: string, ttlSeconds: number): Promise<string> {
    const id = newId('ses');
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    await this.db.query(
      `INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`,
      [id, userId, expiresAt],
    );
    return id;
  }

  async isSessionValid(sessionId: string): Promise<boolean> {
    const res = await this.db.query<{ id: string }>(
      `SELECT id FROM sessions WHERE id = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
      [sessionId],
    );
    return res.rows.length > 0;
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.db.query(`UPDATE sessions SET revoked_at = NOW() WHERE id = $1`, [sessionId]);
  }

  // ==================== WORKSPACES ====================

  async createWorkspace(ownerId: string, name: string): Promise<Workspace> {
    const id = newId('ws');
    const slug = slugify(name);
    const res = await this.db.transaction(async (tx) => {
      const wsRes = await tx.query<{ id: string; name: string; slug: string; created_at: string }>(
        `INSERT INTO workspaces (id, name, slug, owner_id) VALUES ($1, $2, $3, $4)
         RETURNING id, name, slug, created_at`,
        [id, name.trim(), slug, ownerId],
      );
      await tx.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [id, ownerId],
      );
      return wsRes.rows[0];
    });
    return {
      id: res.id,
      name: res.name,
      slug: res.slug,
      role: 'owner',
      boardCount: 0,
      memberCount: 1,
      createdAt: new Date(res.created_at).toISOString(),
    };
  }

  async listWorkspacesForUser(userId: string): Promise<Workspace[]> {
    const res = await this.db.query<{
      id: string;
      name: string;
      slug: string;
      role: Role;
      board_count: string | number;
      member_count: string | number;
      created_at: string;
    }>(
      `SELECT w.id, w.name, w.slug, wm.role, w.created_at,
              (SELECT COUNT(*) FROM boards b WHERE b.workspace_id = w.id) AS board_count,
              (SELECT COUNT(*) FROM workspace_members wm2 WHERE wm2.workspace_id = w.id) AS member_count
       FROM workspaces w
       JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = $1
       ORDER BY w.created_at ASC`,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      role: r.role,
      boardCount: Number(r.board_count),
      memberCount: Number(r.member_count),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async getWorkspaceRole(workspaceId: string, userId: string): Promise<Role | null> {
    const res = await this.db.query<{ role: Role }>(
      `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, userId],
    );
    return res.rows[0]?.role ?? null;
  }

  // ==================== BOARDS & ACCESS CONTROL ====================

  async createBoard(params: {
    workspaceId: string;
    title: string;
    description?: string;
    createdBy: string;
    isEval?: boolean;
  }): Promise<Board> {
    const id = newId('brd');
    const row = await this.db.transaction(async (tx) => {
      const bRes = await tx.query<{
        id: string;
        workspace_id: string;
        title: string;
        description: string;
        is_eval: boolean;
        created_at: string;
        updated_at: string;
      }>(
        `INSERT INTO boards (id, workspace_id, title, description, created_by, is_eval)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, workspace_id, title, description, is_eval, created_at, updated_at`,
        [id, params.workspaceId, params.title, params.description ?? '', params.createdBy, Boolean(params.isEval)],
      );
      await tx.query(
        `INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [id, params.createdBy],
      );
      return bRes.rows[0];
    });
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      title: row.title,
      description: row.description,
      role: 'owner',
      isEval: row.is_eval,
      objectCount: 0,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async listBoardsForUser(userId: string, workspaceId?: string): Promise<Board[]> {
    const params: unknown[] = [userId];
    let wsFilter = '';
    if (workspaceId) {
      params.push(workspaceId);
      wsFilter = 'AND b.workspace_id = $2';
    }
    const res = await this.db.query<{
      id: string;
      workspace_id: string;
      title: string;
      description: string;
      is_eval: boolean;
      created_at: string;
      updated_at: string;
      direct_role: Role | null;
      ws_role: Role | null;
      object_count: string | number | null;
    }>(
      `SELECT b.id, b.workspace_id, b.title, b.description, b.is_eval, b.created_at, b.updated_at,
              bm.role AS direct_role,
              wm.role AS ws_role,
              bs.object_count
       FROM boards b
       LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $1
       LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = $1
       LEFT JOIN board_snapshots bs ON bs.board_id = b.id
       WHERE (bm.user_id IS NOT NULL OR wm.user_id IS NOT NULL)
         AND b.is_eval = FALSE
         ${wsFilter}
       ORDER BY b.updated_at DESC`,
      params,
    );

    return res.rows.map((r) => {
      const role = this.pickHighestRole(r.direct_role, r.ws_role) ?? 'viewer';
      return {
        id: r.id,
        workspaceId: r.workspace_id,
        title: r.title,
        description: r.description,
        role,
        isEval: r.is_eval,
        objectCount: Number(r.object_count ?? 0),
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    });
  }

  private pickHighestRole(a: Role | null | undefined, b: Role | null | undefined): Role | null {
    if (!a && !b) return null;
    if (!a) return b ?? null;
    if (!b) return a;
    return ROLE_RANK[a] >= ROLE_RANK[b] ? a : b;
  }

  async getBoardById(boardId: string): Promise<Omit<Board, 'role'> | null> {
    const res = await this.db.query<{
      id: string;
      workspace_id: string;
      title: string;
      description: string;
      is_eval: boolean;
      created_at: string;
      updated_at: string;
      object_count: string | number | null;
    }>(
      `SELECT b.id, b.workspace_id, b.title, b.description, b.is_eval, b.created_at, b.updated_at, bs.object_count
       FROM boards b
       LEFT JOIN board_snapshots bs ON bs.board_id = b.id
       WHERE b.id = $1`,
      [boardId],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      title: r.title,
      description: r.description,
      isEval: r.is_eval,
      objectCount: Number(r.object_count ?? 0),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  async updateBoard(boardId: string, patch: { title?: string; description?: string }): Promise<void> {
    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [];
    if (patch.title !== undefined) {
      params.push(patch.title);
      sets.push(`title = $${params.length}`);
    }
    if (patch.description !== undefined) {
      params.push(patch.description);
      sets.push(`description = $${params.length}`);
    }
    params.push(boardId);
    await this.db.query(
      `UPDATE boards SET ${sets.join(', ')} WHERE id = $${params.length}`,
      params,
    );
  }

  async deleteBoard(boardId: string): Promise<boolean> {
    const res = await this.db.query(`DELETE FROM boards WHERE id = $1`, [boardId]);
    return res.rowCount > 0;
  }

  async setBoardMember(boardId: string, userId: string, role: Role): Promise<void> {
    await this.db.query(
      `INSERT INTO board_members (board_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [boardId, userId, role],
    );
  }

  async removeBoardMember(boardId: string, userId: string): Promise<void> {
    await this.db.query(`DELETE FROM board_members WHERE board_id = $1 AND user_id = $2`, [
      boardId,
      userId,
    ]);
  }

  async listBoardMembers(boardId: string): Promise<BoardMember[]> {
    const res = await this.db.query<{
      user_id: string;
      email: string;
      name: string;
      avatar_color: string;
      role: Role;
      added_at: string;
    }>(
      `SELECT bm.user_id, u.email, u.name, u.avatar_color, bm.role, bm.added_at
       FROM board_members bm
       JOIN users u ON u.id = bm.user_id
       WHERE bm.board_id = $1
       ORDER BY bm.added_at ASC`,
      [boardId],
    );
    return res.rows.map((r) => ({
      userId: r.user_id,
      email: r.email,
      name: r.name,
      avatarColor: r.avatar_color,
      role: r.role,
      addedAt: new Date(r.added_at).toISOString(),
    }));
  }

  async resolveBoardAccess(
    boardId: string,
    tokenPayload: TokenPayload | null,
    shareToken?: string | null,
  ): Promise<AccessContext | null> {
    const board = await this.getBoardById(boardId);
    if (!board) return null;

    let bestRole: Role | null = null;
    let userId = tokenPayload?.sub ?? '';
    let userName = tokenPayload?.name ?? 'Guest';
    let userColor = tokenPayload?.color ?? '#64748B';
    let userEmail = tokenPayload?.email ?? '';
    let viaShareLink = false;

    if (tokenPayload) {
      // Check eval-scoped token claim strictly for matching board
      if (tokenPayload.evalBoardId && tokenPayload.evalBoardId === boardId && tokenPayload.evalRole) {
        bestRole = this.pickHighestRole(bestRole, tokenPayload.evalRole);
      }

      const memRes = await this.db.query<{ role: Role }>(
        `SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2`,
        [boardId, tokenPayload.sub],
      );
      if (memRes.rows[0]?.role) {
        bestRole = this.pickHighestRole(bestRole, memRes.rows[0].role);
      }

      const wsRes = await this.db.query<{ role: Role }>(
        `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
        [board.workspaceId, tokenPayload.sub],
      );
      if (wsRes.rows[0]?.role) {
        bestRole = this.pickHighestRole(bestRole, wsRes.rows[0].role);
      }
    }

    if (shareToken) {
      const linkRes = await this.db.query<{
        permission: Exclude<Role, 'owner'>;
        revoked_at: string | null;
        expires_at: string | null;
      }>(
        `SELECT permission, revoked_at, expires_at FROM share_links
         WHERE board_id = $1 AND token = $2`,
        [boardId, shareToken],
      );
      const link = linkRes.rows[0];
      if (link && !link.revoked_at && (!link.expires_at || new Date(link.expires_at).getTime() > Date.now())) {
        const before = bestRole;
        bestRole = this.pickHighestRole(bestRole, link.permission);
        if (!before) {
          viaShareLink = true;
          if (!userId) {
            userId = `guest_${shareToken.slice(0, 8)}`;
            userName = `Guest (${link.permission})`;
            userColor = pickAvatarColor(userId);
          }
        }
      }
    }

    if (!bestRole) return null;

    return {
      boardId,
      role: bestRole,
      userId,
      userName,
      userColor,
      userEmail,
      viaShareLink,
    };
  }

  // ==================== SHARE LINKS ====================

  async createShareLink(params: {
    boardId: string;
    permission: Exclude<Role, 'owner'>;
    label: string;
    createdBy: string;
    expiresInHours?: number | null;
  }): Promise<ShareLink> {
    const id = newId('lnk');
    const token = newShareToken();
    const expiresAt = params.expiresInHours
      ? new Date(Date.now() + params.expiresInHours * 3600 * 1000).toISOString()
      : null;

    const res = await this.db.query<{ created_at: string }>(
      `INSERT INTO share_links (id, board_id, token, permission, label, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING created_at`,
      [id, params.boardId, token, params.permission, params.label, params.createdBy, expiresAt],
    );

    return {
      id,
      boardId: params.boardId,
      token,
      permission: params.permission,
      label: params.label,
      expiresAt,
      revokedAt: null,
      createdAt: new Date(res.rows[0].created_at).toISOString(),
    };
  }

  async listShareLinks(boardId: string): Promise<ShareLink[]> {
    const res = await this.db.query<{
      id: string;
      board_id: string;
      token: string;
      permission: Exclude<Role, 'owner'>;
      label: string;
      expires_at: string | null;
      revoked_at: string | null;
      created_at: string;
    }>(
      `SELECT id, board_id, token, permission, label, expires_at, revoked_at, created_at
       FROM share_links WHERE board_id = $1 ORDER BY created_at DESC`,
      [boardId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      boardId: r.board_id,
      token: r.token,
      permission: r.permission,
      label: r.label,
      expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
      revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async revokeShareLink(boardId: string, linkId: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE share_links SET revoked_at = NOW() WHERE id = $1 AND board_id = $2`,
      [linkId, boardId],
    );
    return res.rowCount > 0;
  }

  // ==================== COMMENTS & NOTIFICATIONS ====================

  private async notifyMentions(params: {
    boardId: string;
    commentId: string;
    authorId: string;
    authorName: string;
    body: string;
    mentions: string[];
  }): Promise<void> {
    if (params.mentions.length === 0) return;

    const members = await this.listBoardMembers(params.boardId);
    const notified = new Set<string>();
    const snippet = params.body.length > 140 ? `${params.body.slice(0, 137)}...` : params.body;

    for (const member of members) {
      if (member.userId === params.authorId || notified.has(member.userId)) continue;
      const emailLocal = member.email.split('@')[0].toLowerCase();
      const nameToken = member.name.toLowerCase().replace(/\s+/g, '');
      const firstName = member.name.split(/\s+/)[0].toLowerCase();
      const matches = params.mentions.some(
        (m) => m === emailLocal || m === nameToken || m === firstName || m === member.email.toLowerCase(),
      );
      if (!matches) continue;
      notified.add(member.userId);
      await this.createNotification({
        userId: member.userId,
        boardId: params.boardId,
        commentId: params.commentId,
        type: 'mention',
        title: `${params.authorName} mentioned you`,
        body: snippet,
      });
    }
  }

  async createComment(params: {
    boardId: string;
    objectId: string | null;
    authorId: string;
    authorName: string;
    authorColor: string;
    body: string;
    isAi?: boolean;
  }): Promise<CommentThread> {
    const id = newId('cmt');
    const mentions = extractMentions(params.body);
    const res = await this.db.query<{ created_at: string; updated_at: string }>(
      `INSERT INTO comments (id, board_id, object_id, author_id, author_name, author_color, body, mentions, is_ai)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       RETURNING created_at, updated_at`,
      [
        id,
        params.boardId,
        params.objectId,
        params.authorId,
        params.authorName,
        params.authorColor,
        params.body,
        JSON.stringify(mentions),
        Boolean(params.isAi),
      ],
    );

    if (!params.isAi) {
      await this.notifyMentions({
        boardId: params.boardId,
        commentId: id,
        authorId: params.authorId,
        authorName: params.authorName,
        body: params.body,
        mentions,
      });
    }

    return {
      id,
      boardId: params.boardId,
      objectId: params.objectId,
      authorId: params.authorId,
      authorName: params.authorName,
      authorColor: params.authorColor,
      body: params.body,
      mentions,
      resolved: false,
      resolvedBy: null,
      resolvedAt: null,
      isAi: Boolean(params.isAi),
      replies: [],
      createdAt: new Date(res.rows[0].created_at).toISOString(),
      updatedAt: new Date(res.rows[0].updated_at).toISOString(),
    };
  }

  async listComments(boardId: string): Promise<CommentThread[]> {
    const res = await this.db.query<{
      id: string;
      board_id: string;
      object_id: string | null;
      author_id: string;
      author_name: string;
      author_color: string;
      body: string;
      mentions: string[];
      resolved: boolean;
      resolved_by: string | null;
      resolved_at: string | null;
      is_ai: boolean;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, board_id, object_id, author_id, author_name, author_color, body, mentions,
              resolved, resolved_by, resolved_at, is_ai, created_at, updated_at
       FROM comments
       WHERE board_id = $1
       ORDER BY created_at DESC`,
      [boardId],
    );

    if (res.rows.length === 0) return [];

    const replyRes = await this.db.query<{
      id: string;
      comment_id: string;
      author_id: string;
      author_name: string;
      author_color: string;
      body: string;
      mentions: string[];
      created_at: string;
    }>(
      `SELECT r.id, r.comment_id, r.author_id, r.author_name, r.author_color, r.body, r.mentions, r.created_at
       FROM comment_replies r
       JOIN comments c ON c.id = r.comment_id
       WHERE c.board_id = $1
       ORDER BY r.created_at ASC`,
      [boardId],
    );

    const repliesByComment = new Map<string, CommentReply[]>();
    for (const r of replyRes.rows) {
      const list = repliesByComment.get(r.comment_id) ?? [];
      list.push({
        id: r.id,
        commentId: r.comment_id,
        authorId: r.author_id,
        authorName: r.author_name,
        authorColor: r.author_color,
        body: r.body,
        mentions: Array.isArray(r.mentions) ? r.mentions : [],
        createdAt: new Date(r.created_at).toISOString(),
      });
      repliesByComment.set(r.comment_id, list);
    }

    return res.rows.map((c) => ({
      id: c.id,
      boardId: c.board_id,
      objectId: c.object_id,
      authorId: c.author_id,
      authorName: c.author_name,
      authorColor: c.author_color,
      body: c.body,
      mentions: Array.isArray(c.mentions) ? c.mentions : [],
      resolved: c.resolved,
      resolvedBy: c.resolved_by,
      resolvedAt: c.resolved_at ? new Date(c.resolved_at).toISOString() : null,
      isAi: c.is_ai,
      replies: repliesByComment.get(c.id) ?? [],
      createdAt: new Date(c.created_at).toISOString(),
      updatedAt: new Date(c.updated_at).toISOString(),
    }));
  }

  async addReply(params: {
    boardId: string;
    commentId: string;
    authorId: string;
    authorName: string;
    authorColor: string;
    body: string;
  }): Promise<CommentReply | null> {
    const check = await this.db.query<{ id: string }>(
      `SELECT id FROM comments WHERE id = $1 AND board_id = $2`,
      [params.commentId, params.boardId],
    );
    if (check.rows.length === 0) return null;

    const id = newId('rpl');
    const mentions = extractMentions(params.body);
    const res = await this.db.query<{ created_at: string }>(
      `INSERT INTO comment_replies (id, comment_id, author_id, author_name, author_color, body, mentions)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING created_at`,
      [
        id,
        params.commentId,
        params.authorId,
        params.authorName,
        params.authorColor,
        params.body,
        JSON.stringify(mentions),
      ],
    );
    await this.db.query(`UPDATE comments SET updated_at = NOW() WHERE id = $1`, [params.commentId]);

    await this.notifyMentions({
      boardId: params.boardId,
      commentId: params.commentId,
      authorId: params.authorId,
      authorName: params.authorName,
      body: params.body,
      mentions,
    });

    return {
      id,
      commentId: params.commentId,
      authorId: params.authorId,
      authorName: params.authorName,
      authorColor: params.authorColor,
      body: params.body,
      mentions,
      createdAt: new Date(res.rows[0].created_at).toISOString(),
    };
  }

  async setCommentResolved(
    boardId: string,
    commentId: string,
    resolved: boolean,
    userId: string,
  ): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE comments
       SET resolved = $1,
           resolved_by = $2,
           resolved_at = $3,
           updated_at = NOW()
       WHERE id = $4 AND board_id = $5`,
      [resolved, resolved ? userId : null, resolved ? new Date().toISOString() : null, commentId, boardId],
    );
    return res.rowCount > 0;
  }

  async createNotification(params: {
    userId: string;
    boardId: string;
    commentId: string | null;
    type: NotificationItem['type'];
    title: string;
    body: string;
  }): Promise<void> {
    const id = newId('ntf');
    await this.db.query(
      `INSERT INTO notifications (id, user_id, board_id, comment_id, type, title, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, params.userId, params.boardId, params.commentId, params.type, params.title, params.body],
    );
  }

  async listNotifications(userId: string): Promise<{ items: NotificationItem[]; unreadCount: number }> {
    const res = await this.db.query<{
      id: string;
      user_id: string;
      board_id: string;
      board_title: string | null;
      comment_id: string | null;
      type: NotificationItem['type'];
      title: string;
      body: string;
      read_at: string | null;
      created_at: string;
    }>(
      `SELECT n.id, n.user_id, n.board_id, b.title AS board_title, n.comment_id, n.type, n.title, n.body, n.read_at, n.created_at
       FROM notifications n
       LEFT JOIN boards b ON b.id = n.board_id
       WHERE n.user_id = $1
       ORDER BY n.created_at DESC
       LIMIT 50`,
      [userId],
    );
    const items: NotificationItem[] = res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      boardId: r.board_id,
      boardTitle: r.board_title ?? undefined,
      commentId: r.comment_id,
      type: r.type,
      title: r.title,
      body: r.body,
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
    const unreadCount = items.filter((i) => !i.readAt).length;
    return { items, unreadCount };
  }

  async markNotificationsRead(userId: string, notificationId?: string): Promise<void> {
    if (notificationId) {
      await this.db.query(
        `UPDATE notifications SET read_at = NOW() WHERE id = $1 AND user_id = $2 AND read_at IS NULL`,
        [notificationId, userId],
      );
    } else {
      await this.db.query(
        `UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL`,
        [userId],
      );
    }
  }

  // ==================== AI JOBS ====================

  private mapAiJobRow(r: Record<string, unknown>): AIJob {
    return {
      id: String(r.id),
      boardId: String(r.board_id),
      type: r.type as AIJobType,
      status: r.status as AIJobStatus,
      progress: Number(r.progress ?? 0),
      statusMessage: String(r.status_message ?? ''),
      provider: String(r.provider ?? 'pending'),
      prompt: String(r.prompt ?? ''),
      selectedObjectIds: Array.isArray(r.selected_object_ids)
        ? (r.selected_object_ids as string[])
        : [],
      initiatingUserId: String(r.initiating_user_id),
      initiatingUserName: r.initiating_user_name ? String(r.initiating_user_name) : undefined,
      resultSummary: r.result_summary ? String(r.result_summary) : null,
      operations: Array.isArray(r.operations) ? (r.operations as AIOperation[]) : [],
      inverse: (r.inverse as AIOperationInverse | null) ?? null,
      undoneAt: r.undone_at ? new Date(String(r.undone_at)).toISOString() : null,
      error: r.error ? String(r.error) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    };
  }

  async createAiJob(params: {
    boardId: string;
    type: AIJobType;
    prompt: string;
    selectedObjectIds: string[];
    initiatingUserId: string;
    initiatingUserName: string;
  }): Promise<AIJob> {
    const id = newId('aij');
    const res = await this.db.query(
      `INSERT INTO ai_jobs (id, board_id, type, status, progress, status_message, prompt, selected_object_ids, initiating_user_id, initiating_user_name)
       VALUES ($1, $2, $3, 'queued', 0, 'Queued for AI worker', $4, $5::jsonb, $6, $7)
       RETURNING *`,
      [
        id,
        params.boardId,
        params.type,
        params.prompt,
        JSON.stringify(params.selectedObjectIds),
        params.initiatingUserId,
        params.initiatingUserName,
      ],
    );
    return this.mapAiJobRow(res.rows[0]);
  }

  async getAiJob(boardId: string, jobId: string): Promise<AIJob | null> {
    const res = await this.db.query(
      `SELECT * FROM ai_jobs WHERE id = $1 AND board_id = $2`,
      [jobId, boardId],
    );
    if (res.rows.length === 0) return null;
    return this.mapAiJobRow(res.rows[0]);
  }

  async listAiJobs(boardId: string): Promise<AIJob[]> {
    const res = await this.db.query(
      `SELECT * FROM ai_jobs WHERE board_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [boardId],
    );
    return res.rows.map((r) => this.mapAiJobRow(r));
  }

  async updateAiJob(
    jobId: string,
    patch: {
      status?: AIJobStatus;
      progress?: number;
      statusMessage?: string;
      provider?: string;
      resultSummary?: string | null;
      operations?: AIOperation[];
      inverse?: AIOperationInverse | null;
      undoneAt?: string | null;
      error?: string | null;
    },
  ): Promise<void> {
    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [];

    const push = (col: string, val: unknown, cast = '') => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };

    if (patch.status !== undefined) push('status', patch.status);
    if (patch.progress !== undefined) push('progress', patch.progress);
    if (patch.statusMessage !== undefined) push('status_message', patch.statusMessage);
    if (patch.provider !== undefined) push('provider', patch.provider);
    if (patch.resultSummary !== undefined) push('result_summary', patch.resultSummary);
    if (patch.operations !== undefined) push('operations', JSON.stringify(patch.operations), '::jsonb');
    if (patch.inverse !== undefined) push('inverse', patch.inverse ? JSON.stringify(patch.inverse) : null, '::jsonb');
    if (patch.undoneAt !== undefined) push('undone_at', patch.undoneAt);
    if (patch.error !== undefined) push('error', patch.error);

    params.push(jobId);
    await this.db.query(
      `UPDATE ai_jobs SET ${sets.join(', ')} WHERE id = $${params.length}`,
      params,
    );
  }
}
