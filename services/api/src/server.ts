import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import {
  aiJobRequestSchema,
  addMemberSchema,
  canComment,
  canEdit,
  canManage,
  createBoardSchema,
  createCommentSchema,
  createObjectSchema,
  createReplySchema,
  createShareLinkSchema,
  createVersionSchema,
  createWorkspaceSchema,
  getTemplateById,
  loginSchema,
  patchObjectSchema,
  registerSchema,
  templateIdSchema,
  toEvalObjectDTO,
  updateBoardSchema,
  type Role,
} from '@mirro/shared';
import {
  AiJobProcessor,
  extractBearerToken,
  hashPassword,
  newId,
  signToken,
  verifyPassword,
  verifyToken,
  type AccessContext,
  type BoardDocManager,
  type DbClient,
  type MessageBus,
  type MirroConfig,
  type MirroRepository,
  type TokenPayload,
} from '@mirro/core';
import { createRealtimeServer, type RealtimeServerHandle } from '@mirro/realtime';
import { z } from 'zod';

export interface ApiContext {
  config: MirroConfig;
  db: DbClient;
  bus: MessageBus;
  repo: MirroRepository;
  docs: BoardDocManager;
  ai: AiJobProcessor;
}

export interface ApiServerHandle {
  app: FastifyInstance;
  realtime?: RealtimeServerHandle;
  stopWorker?: () => void;
  close: () => Promise<void>;
}

function getShareTokenFromReq(req: FastifyRequest): string | null {
  const q = req.query as Record<string, unknown> | undefined;
  if (typeof q?.shareToken === 'string' && q.shareToken.trim()) {
    return q.shareToken.trim();
  }
  const h = req.headers['x-share-token'];
  if (typeof h === 'string' && h.trim()) return h.trim();
  return null;
}

function sendZodError(reply: FastifyReply, err: z.ZodError) {
  return reply.code(400).send({
    error: 'Validation failed',
    details: err.flatten(),
  });
}

export async function createApiServer(ctx: ApiContext): Promise<ApiServerHandle> {
  const { config, db, bus, repo, docs, ai } = ctx;
  const app = Fastify({ logger: false, bodyLimit: 10 * 1024 * 1024 });

  await app.register(cors, {
    origin:
      config.corsOrigin === '*'
        ? true
        : config.corsOrigin.split(',').map((s) => s.trim()),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Share-Token'],
  });

  // Helper: authenticate bearer token (optional or required)
  async function authenticate(req: FastifyRequest): Promise<TokenPayload | null> {
    const token = extractBearerToken(
      typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
    );
    if (!token) return null;
    const payload = verifyToken(token, config.jwtSecret);
    if (!payload) return null;
    if (payload.sid) {
      const ok = await repo.isSessionValid(payload.sid);
      if (!ok) return null;
    }
    return payload;
  }

  async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<TokenPayload | null> {
    const payload = await authenticate(req);
    if (!payload) {
      void reply.code(401).send({ error: 'Unauthorized' });
      return null;
    }
    return payload;
  }

  async function requireBoardAccess(
    req: FastifyRequest,
    reply: FastifyReply,
    boardId: string,
    check: (role: Role) => boolean,
    forbiddenMessage = 'Insufficient permissions for this action.',
  ): Promise<AccessContext | null> {
    const payload = await authenticate(req);
    const shareToken = getShareTokenFromReq(req);

    const board = await repo.getBoardById(boardId);
    if (!board) {
      void reply.code(404).send({ error: 'Board not found' });
      return null;
    }

    if (!payload && !shareToken) {
      void reply.code(401).send({ error: 'Unauthorized' });
      return null;
    }

    const access = await repo.resolveBoardAccess(boardId, payload, shareToken);
    if (!access) {
      void reply.code(403).send({ error: 'Access denied to this board' });
      return null;
    }
    if (!check(access.role)) {
      void reply.code(403).send({ error: forbiddenMessage });
      return null;
    }
    return access;
  }

  // ==================== HEALTH ====================

  app.get('/health', async () => {
    return {
      status: 'ok',
      service: 'mirro-api',
      evalMode: config.evalMode,
      db: db.kind,
      bus: bus.kind,
      aiProvider: config.ai.geminiApiKey
        ? 'gemini'
        : config.ai.openaiApiKey
          ? 'openai'
          : 'deterministic-fallback',
      instanceId: config.instanceId,
      timestamp: new Date().toISOString(),
    };
  });

  // ==================== AUTH ====================

  app.post('/api/auth/register', async (req, reply) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const existing = await repo.findUserByEmail(parsed.data.email);
    if (existing) {
      return reply.code(409).send({ error: 'An account with this email already exists.' });
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const user = await repo.createUser(parsed.data.email, parsed.data.name, passwordHash);
    const sessionId = await repo.createSession(user.id, config.tokenTtlSeconds);
    const workspace = await repo.createWorkspace(user.id, `${user.name.split(' ')[0]}'s Workspace`);

    // Create a welcoming starter board with System Design template
    const starter = await repo.createBoard({
      workspaceId: workspace.id,
      title: 'Welcome to Mirro',
      description: 'Try editing stickies, inviting teammates, or running the AI Facilitator.',
      createdBy: user.id,
    });
    const starterObjects = getTemplateById('retrospective').buildObjects(0, 0, user.id);
    await docs.seedObjects(starter.id, starterObjects, user.id);
    await docs.createVersion(starter.id, 'Initial starter board', user.id, user.name);

    const token = signToken(
      {
        sub: user.id,
        email: user.email,
        name: user.name,
        color: user.avatarColor,
        sid: sessionId,
      },
      config.jwtSecret,
      config.tokenTtlSeconds,
    );

    return reply.code(201).send({
      token,
      user,
      defaultWorkspace: workspace,
      starterBoardId: starter.id,
    });
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const found = await repo.findUserByEmail(parsed.data.email);
    if (!found) {
      return reply.code(401).send({ error: 'Invalid email or password.' });
    }

    const valid = await verifyPassword(parsed.data.password, found.passwordHash);
    if (!valid) {
      return reply.code(401).send({ error: 'Invalid email or password.' });
    }

    const sessionId = await repo.createSession(found.id, config.tokenTtlSeconds);
    const token = signToken(
      {
        sub: found.id,
        email: found.email,
        name: found.name,
        color: found.avatarColor,
        sid: sessionId,
      },
      config.jwtSecret,
      config.tokenTtlSeconds,
    );

    return reply.send({
      token,
      user: {
        id: found.id,
        email: found.email,
        name: found.name,
        avatarColor: found.avatarColor,
        createdAt: found.createdAt,
      },
    });
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const payload = await authenticate(req);
    if (payload?.sid) {
      await repo.revokeSession(payload.sid);
    }
    return reply.send({ ok: true });
  });

  app.get('/api/auth/me', async (req, reply) => {
    const payload = await requireAuth(req, reply);
    if (!payload) return;
    const user = await repo.findUserById(payload.sub);
    if (!user) return reply.code(401).send({ error: 'User not found' });
    return reply.send({ user });
  });

  // ==================== WORKSPACES ====================

  app.get('/api/workspaces', async (req, reply) => {
    const payload = await requireAuth(req, reply);
    if (!payload) return;
    const workspaces = await repo.listWorkspacesForUser(payload.sub);
    return reply.send({ workspaces });
  });

  app.post('/api/workspaces', async (req, reply) => {
    const payload = await requireAuth(req, reply);
    if (!payload) return;
    const parsed = createWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);
    const workspace = await repo.createWorkspace(payload.sub, parsed.data.name);
    return reply.code(201).send({ workspace });
  });

  // ==================== BOARDS ====================

  app.get('/api/boards', async (req, reply) => {
    const payload = await requireAuth(req, reply);
    if (!payload) return;
    const q = req.query as { workspaceId?: string };
    const boards = await repo.listBoardsForUser(payload.sub, q.workspaceId);
    return reply.send({ boards });
  });

  app.post('/api/boards', async (req, reply) => {
    const payload = await requireAuth(req, reply);
    if (!payload) return;
    const parsed = createBoardSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const wsRole = await repo.getWorkspaceRole(parsed.data.workspaceId, payload.sub);
    if (!wsRole || !canEdit(wsRole)) {
      return reply.code(403).send({ error: 'Cannot create boards in this workspace.' });
    }

    const board = await repo.createBoard({
      workspaceId: parsed.data.workspaceId,
      title: parsed.data.title,
      description: parsed.data.description,
      createdBy: payload.sub,
    });

    const tmpl = getTemplateById(parsed.data.template);
    const objs = tmpl.buildObjects(0, 0, payload.sub);
    if (objs.length > 0) {
      await docs.seedObjects(board.id, objs, payload.sub);
    }
    await docs.createVersion(board.id, `Created (${tmpl.name})`, payload.sub, payload.name);

    return reply.code(201).send({ board: { ...board, objectCount: objs.length } });
  });

  app.get('/api/boards/:boardId', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, () => true);
    if (!access) return;

    const board = await repo.getBoardById(boardId);
    if (!board) return reply.code(404).send({ error: 'Board not found' });

    const members = await repo.listBoardMembers(boardId);
    const shareLinks = canManage(access.role) ? await repo.listShareLinks(boardId) : [];
    const objects = await docs.getObjects(boardId);

    return reply.send({
      board: { ...board, role: access.role, objectCount: objects.length },
      role: access.role,
      currentUser: {
        id: access.userId,
        name: access.userName,
        email: access.userEmail,
        color: access.userColor,
        viaShareLink: Boolean(access.viaShareLink),
      },
      members,
      shareLinks,
    });
  });

  app.patch('/api/boards/:boardId', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, canManage, 'Only owners can update board settings.');
    if (!access) return;
    const parsed = updateBoardSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);
    await repo.updateBoard(boardId, parsed.data);
    const board = await repo.getBoardById(boardId);
    return reply.send({ board: { ...board, role: access.role } });
  });

  app.delete('/api/boards/:boardId', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, canManage, 'Only owners can delete boards.');
    if (!access) return;
    await docs.evictBoard(boardId);
    await repo.deleteBoard(boardId);
    return reply.send({ deleted: true, boardId });
  });

  // Members management
  app.post('/api/boards/:boardId/members', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, canManage, 'Only owners can manage board members.');
    if (!access) return;
    const parsed = addMemberSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const target = await repo.findUserByEmail(parsed.data.email);
    if (!target) {
      return reply.code(404).send({ error: 'No Mirro user found with that email address.' });
    }
    await repo.setBoardMember(boardId, target.id, parsed.data.role);
    const members = await repo.listBoardMembers(boardId);
    return reply.send({ members });
  });

  app.delete('/api/boards/:boardId/members/:userId', async (req, reply) => {
    const { boardId, userId } = req.params as { boardId: string; userId: string };
    const access = await requireBoardAccess(req, reply, boardId, canManage, 'Only owners can remove members.');
    if (!access) return;
    await repo.removeBoardMember(boardId, userId);
    const members = await repo.listBoardMembers(boardId);
    return reply.send({ members });
  });

  // Share links
  app.get('/api/boards/:boardId/share-links', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, canManage, 'Only owners can view share links.');
    if (!access) return;
    const shareLinks = await repo.listShareLinks(boardId);
    return reply.send({ shareLinks });
  });

  app.post('/api/boards/:boardId/share-links', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, canManage, 'Only owners can create share links.');
    if (!access) return;
    const parsed = createShareLinkSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);
    const shareLink = await repo.createShareLink({
      boardId,
      permission: parsed.data.permission,
      label: parsed.data.label,
      createdBy: access.userId,
      expiresInHours: parsed.data.expiresInHours ?? null,
    });
    return reply.code(201).send({ shareLink });
  });

  app.delete('/api/boards/:boardId/share-links/:linkId', async (req, reply) => {
    const { boardId, linkId } = req.params as { boardId: string; linkId: string };
    const access = await requireBoardAccess(req, reply, boardId, canManage, 'Only owners can revoke share links.');
    if (!access) return;
    await repo.revokeShareLink(boardId, linkId);
    return reply.send({ revoked: true, linkId });
  });

  // ==================== REQUIRED EVALUATION ENDPOINT ====================

  app.post('/api/eval/session', async (_req, reply) => {
    if (!config.evalMode) {
      return reply.code(404).send({
        error: 'Evaluation mode is disabled on this server (set EVAL_MODE=true to enable).',
      });
    }

    const suffix = newId('eval').slice(5);
    const dummyPass = await hashPassword(newId('pw'));

    const owner = await repo.createUser(`owner+${suffix}@eval.mirro.local`, 'Eval Owner', dummyPass);
    const editor = await repo.createUser(`editor+${suffix}@eval.mirro.local`, 'Eval Editor', dummyPass);
    const commenter = await repo.createUser(`commenter+${suffix}@eval.mirro.local`, 'Eval Commenter', dummyPass);
    const viewer = await repo.createUser(`viewer+${suffix}@eval.mirro.local`, 'Eval Viewer', dummyPass);

    const ws = await repo.createWorkspace(owner.id, `Eval Workspace ${suffix}`);
    const board = await repo.createBoard({
      workspaceId: ws.id,
      title: `Evaluation Board ${suffix}`,
      description: 'Automated evaluation session board with 4 role-scoped users.',
      createdBy: owner.id,
      isEval: true,
    });

    await repo.setBoardMember(board.id, owner.id, 'owner');
    await repo.setBoardMember(board.id, editor.id, 'editor');
    await repo.setBoardMember(board.id, commenter.id, 'commenter');
    await repo.setBoardMember(board.id, viewer.id, 'viewer');

    await docs.createVersion(board.id, 'Initial evaluation board', owner.id, owner.name);

    const ttl = config.tokenTtlSeconds;
    const owner_token = signToken(
      { sub: owner.id, email: owner.email, name: owner.name, color: owner.avatarColor, evalBoardId: board.id, evalRole: 'owner' },
      config.jwtSecret,
      ttl,
    );
    const editor_token = signToken(
      { sub: editor.id, email: editor.email, name: editor.name, color: editor.avatarColor, evalBoardId: board.id, evalRole: 'editor' },
      config.jwtSecret,
      ttl,
    );
    const commenter_token = signToken(
      { sub: commenter.id, email: commenter.email, name: commenter.name, color: commenter.avatarColor, evalBoardId: board.id, evalRole: 'commenter' },
      config.jwtSecret,
      ttl,
    );
    const viewer_token = signToken(
      { sub: viewer.id, email: viewer.email, name: viewer.name, color: viewer.avatarColor, evalBoardId: board.id, evalRole: 'viewer' },
      config.jwtSecret,
      ttl,
    );

    return reply.code(201).send({
      board_id: board.id,
      owner_token,
      editor_token,
      commenter_token,
      viewer_token,
    });
  });

  // ==================== OBJECTS (EXACT EVAL CONTRACT) ====================

  app.get('/api/boards/:boardId/objects', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, () => true);
    if (!access) return;

    const objects = await docs.getObjects(boardId);
    return reply.send({
      objects: objects.map(toEvalObjectDTO),
    });
  });

  app.post('/api/boards/:boardId/objects', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(
      req,
      reply,
      boardId,
      canEdit,
      'Only owners and editors can create board objects.',
    );
    if (!access) return;

    const parsed = createObjectSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const created = await docs.createObject(boardId, parsed.data, access.userId);
    return reply.code(201).send({ id: created.id });
  });

  app.patch('/api/boards/:boardId/objects/:id', async (req, reply) => {
    const { boardId, id } = req.params as { boardId: string; id: string };
    const access = await requireBoardAccess(
      req,
      reply,
      boardId,
      canEdit,
      'Only owners and editors can modify board objects.',
    );
    if (!access) return;

    const parsed = patchObjectSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const updated = await docs.patchObject(boardId, id, parsed.data, access.userId);
    if (!updated) {
      return reply.code(404).send({ error: 'Object not found' });
    }
    return reply.send(toEvalObjectDTO(updated));
  });

  app.delete('/api/boards/:boardId/objects/:id', async (req, reply) => {
    const { boardId, id } = req.params as { boardId: string; id: string };
    const access = await requireBoardAccess(
      req,
      reply,
      boardId,
      canEdit,
      'Only owners and editors can delete board objects.',
    );
    if (!access) return;

    const deleted = await docs.deleteObject(boardId, id, access.userId);
    if (!deleted) {
      return reply.code(404).send({ error: 'Object not found' });
    }
    return reply.send({ deleted: true, id });
  });

  app.post('/api/boards/:boardId/template', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, canEdit, 'Only owners and editors can insert templates.');
    if (!access) return;

    const body = z
      .object({
        template: templateIdSchema,
        offsetX: z.number().finite().optional().default(0),
        offsetY: z.number().finite().optional().default(0),
      })
      .safeParse(req.body);
    if (!body.success) return sendZodError(reply, body.error);

    const tmpl = getTemplateById(body.data.template);
    const objs = tmpl.buildObjects(body.data.offsetX, body.data.offsetY, access.userId);
    await docs.seedObjects(boardId, objs, access.userId);
    return reply.send({ inserted: objs.length, template: tmpl.id });
  });

  // ==================== VERSIONS & COMPACTION ====================

  app.get('/api/boards/:boardId/versions', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, () => true);
    if (!access) return;
    const versions = await docs.listVersions(boardId);
    return reply.send({ versions });
  });

  app.post('/api/boards/:boardId/versions', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, canEdit, 'Only owners and editors can save versions.');
    if (!access) return;
    const parsed = createVersionSchema.safeParse(req.body ?? {});
    if (!parsed.success) return sendZodError(reply, parsed.error);
    const version = await docs.createVersion(boardId, parsed.data.label, access.userId, access.userName);
    return reply.code(201).send({ version });
  });

  app.post('/api/boards/:boardId/versions/:versionId/restore', async (req, reply) => {
    const { boardId, versionId } = req.params as { boardId: string; versionId: string };
    const access = await requireBoardAccess(req, reply, boardId, canEdit, 'Only owners and editors can restore versions.');
    if (!access) return;
    try {
      const result = await docs.restoreVersion(boardId, versionId, access.userId, access.userName);
      return reply.send(result);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : 'Version not found' });
    }
  });

  app.post('/api/boards/:boardId/compact', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, canEdit, 'Insufficient permissions to compact board.');
    if (!access) return;
    const result = await docs.compactBoard(boardId);
    return reply.send(result);
  });

  // ==================== COMMENTS & NOTIFICATIONS ====================

  app.get('/api/boards/:boardId/comments', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, () => true);
    if (!access) return;
    const comments = await repo.listComments(boardId);
    return reply.send({ comments });
  });

  app.post('/api/boards/:boardId/comments', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(
      req,
      reply,
      boardId,
      canComment,
      'Viewers cannot post comments.',
    );
    if (!access) return;

    const parsed = createCommentSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const comment = await repo.createComment({
      boardId,
      objectId: parsed.data.objectId ?? null,
      authorId: access.userId,
      authorName: access.userName,
      authorColor: access.userColor,
      body: parsed.data.body,
    });
    await docs.publishEvent(boardId, 'comments_updated', { commentId: comment.id });
    return reply.code(201).send({ comment });
  });

  app.post('/api/boards/:boardId/comments/:commentId/replies', async (req, reply) => {
    const { boardId, commentId } = req.params as { boardId: string; commentId: string };
    const access = await requireBoardAccess(
      req,
      reply,
      boardId,
      canComment,
      'Viewers cannot reply to comments.',
    );
    if (!access) return;

    const parsed = createReplySchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const replyItem = await repo.addReply({
      boardId,
      commentId,
      authorId: access.userId,
      authorName: access.userName,
      authorColor: access.userColor,
      body: parsed.data.body,
    });
    if (!replyItem) return reply.code(404).send({ error: 'Comment thread not found' });
    await docs.publishEvent(boardId, 'comments_updated', { commentId });
    return reply.code(201).send({ reply: replyItem });
  });

  app.patch('/api/boards/:boardId/comments/:commentId', async (req, reply) => {
    const { boardId, commentId } = req.params as { boardId: string; commentId: string };
    const access = await requireBoardAccess(
      req,
      reply,
      boardId,
      canComment,
      'Viewers cannot resolve or reopen comments.',
    );
    if (!access) return;

    const body = z.object({ resolved: z.boolean() }).safeParse(req.body);
    if (!body.success) return sendZodError(reply, body.error);

    const ok = await repo.setCommentResolved(boardId, commentId, body.data.resolved, access.userId);
    if (!ok) return reply.code(404).send({ error: 'Comment thread not found' });
    await docs.publishEvent(boardId, 'comments_updated', { commentId, resolved: body.data.resolved });
    return reply.send({ ok: true, commentId, resolved: body.data.resolved });
  });

  app.get('/api/notifications', async (req, reply) => {
    const payload = await requireAuth(req, reply);
    if (!payload) return;
    const data = await repo.listNotifications(payload.sub);
    return reply.send(data);
  });

  app.post('/api/notifications/read', async (req, reply) => {
    const payload = await requireAuth(req, reply);
    if (!payload) return;
    const body = z.object({ id: z.string().optional() }).safeParse(req.body ?? {});
    await repo.markNotificationsRead(payload.sub, body.success ? body.data.id : undefined);
    return reply.send({ ok: true });
  });

  // ==================== AI FACILITATOR ====================

  app.get('/api/boards/:boardId/ai/jobs', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const access = await requireBoardAccess(req, reply, boardId, () => true);
    if (!access) return;
    const jobs = await repo.listAiJobs(boardId);
    return reply.send({ jobs });
  });

  app.get('/api/boards/:boardId/ai/jobs/:jobId', async (req, reply) => {
    const { boardId, jobId } = req.params as { boardId: string; jobId: string };
    const access = await requireBoardAccess(req, reply, boardId, () => true);
    if (!access) return;
    const job = await repo.getAiJob(boardId, jobId);
    if (!job) return reply.code(404).send({ error: 'AI job not found' });
    return reply.send({ job });
  });

  app.post('/api/boards/:boardId/ai/jobs', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const parsed = aiJobRequestSchema.safeParse(req.body);
    if (!parsed.success) return sendZodError(reply, parsed.error);

    const permCheck = parsed.data.type === 'critique' ? canComment : canEdit;
    const access = await requireBoardAccess(
      req,
      reply,
      boardId,
      permCheck,
      'You do not have permission to run this AI facilitator action.',
    );
    if (!access) return;

    const job = await repo.createAiJob({
      boardId,
      type: parsed.data.type,
      prompt: parsed.data.prompt,
      selectedObjectIds: parsed.data.selectedObjectIds,
      initiatingUserId: access.userId,
      initiatingUserName: access.userName,
    });

    await ai.enqueue(boardId, job.id);
    return reply.code(202).send({ job });
  });

  app.post('/api/boards/:boardId/ai/jobs/:jobId/undo', async (req, reply) => {
    const { boardId, jobId } = req.params as { boardId: string; jobId: string };
    const access = await requireBoardAccess(
      req,
      reply,
      boardId,
      canEdit,
      'Only owners and editors can undo AI changes.',
    );
    if (!access) return;

    const job = await repo.getAiJob(boardId, jobId);
    if (!job) return reply.code(404).send({ error: 'AI job not found' });
    if (job.status !== 'completed') {
      return reply.code(400).send({ error: 'Only completed AI jobs can be undone.' });
    }
    if (job.undoneAt) {
      return reply.code(400).send({ error: 'This AI job has already been undone.' });
    }
    if (!job.inverse) {
      return reply.code(400).send({ error: 'This AI job made no canvas object edits to undo.' });
    }
    if (job.initiatingUserId !== access.userId && !canManage(access.role)) {
      return reply.code(403).send({ error: 'Only the initiating user or board owner can undo this AI job.' });
    }

    await docs.undoAiJob(boardId, jobId, job.inverse, access.userId);
    const undoneAt = new Date().toISOString();
    await repo.updateAiJob(jobId, { undoneAt });
    await docs.publishEvent(boardId, 'ai_job_updated', {
      jobId,
      status: 'completed',
      undoneAt,
    });

    return reply.send({ ok: true, jobId, undoneAt });
  });

  // Optionally attach embedded realtime WS server on the same HTTP port
  let realtime: RealtimeServerHandle | undefined;
  if (config.embeddedRealtime) {
    realtime = createRealtimeServer({
      config,
      repo,
      docs,
      bus,
      httpServer: app.server,
      path: '/ws',
    });
  }

  let stopWorker: (() => void) | undefined;
  if (config.embeddedWorker) {
    stopWorker = await ai.startWorker();
  }

  return {
    app,
    realtime,
    stopWorker,
    close: async () => {
      stopWorker?.();
      if (realtime) await realtime.close();
      await app.close();
    },
  };
}
