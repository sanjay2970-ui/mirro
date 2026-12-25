import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { canEdit, type PresenceCursor, type Role } from '@mirro/shared';
import {
  boardEventChannel,
  extractBearerToken,
  verifyToken,
  type BoardDocManager,
  type MessageBus,
  type MirroConfig,
  type MirroRepository,
} from '@mirro/core';

export const WS_MSG_SYNC_STEP1 = 0x01;
export const WS_MSG_SYNC_UPDATE = 0x02;
export const WS_MSG_CLIENT_UPDATE = 0x03;
export const WS_MSG_REQUEST_DIFF = 0x04;

export function encodeBinaryFrame(tag: number, payload: Uint8Array): Uint8Array {
  const buf = new Uint8Array(1 + payload.byteLength);
  buf[0] = tag;
  buf.set(payload, 1);
  return buf;
}

export function boardPresenceChannel(boardId: string): string {
  return `mirro:board:${boardId}:presence`;
}

interface RoomClient {
  ws: WebSocket;
  userId: string;
  userName: string;
  userColor: string;
  role: Role;
  cursor: PresenceCursor;
}

interface RoomState {
  boardId: string;
  clients: Set<RoomClient>;
  remoteCursors: Map<string, PresenceCursor>;
  unsubscribeDoc: () => void;
  unsubscribeEvents: () => void;
  unsubscribePresence: () => void;
}

export interface RealtimeServerHandle {
  wss: WebSocketServer;
  httpServer?: HttpServer;
  port?: number;
  close: () => Promise<void>;
  getRoomClientCount: (boardId: string) => number;
}

export interface CreateRealtimeOptions {
  config: MirroConfig;
  repo: MirroRepository;
  docs: BoardDocManager;
  bus: MessageBus;
  /** Attach to an existing HTTP server (embedded mode) or create a dedicated one */
  httpServer?: HttpServer;
  path?: string;
}

export function createRealtimeServer(options: CreateRealtimeOptions): RealtimeServerHandle {
  const { config, repo, docs, bus } = options;
  const ownServer = !options.httpServer;
  const httpServer =
    options.httpServer ??
    createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'realtime',
            instanceId: config.instanceId,
            rooms: rooms.size,
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

  const wss = new WebSocketServer({
    server: httpServer,
    path: options.path ?? '/ws',
  });

  const rooms = new Map<string, RoomState>();
  const roomLoading = new Map<string, Promise<RoomState>>();

  function broadcastBinary(room: RoomState, frame: Uint8Array, except?: WebSocket) {
    for (const c of room.clients) {
      if (c.ws === except) continue;
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(frame);
      }
    }
  }

  function broadcastJson(room: RoomState, payload: unknown, except?: WebSocket) {
    const raw = JSON.stringify(payload);
    for (const c of room.clients) {
      if (c.ws === except) continue;
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(raw);
      }
    }
  }

  function collectPresence(room: RoomState): PresenceCursor[] {
    const now = Date.now();
    const list: PresenceCursor[] = [];
    for (const c of room.clients) {
      list.push(c.cursor);
    }
    for (const [key, cur] of room.remoteCursors) {
      if (now - cur.lastSeen > 30000) {
        room.remoteCursors.delete(key);
      } else {
        list.push(cur);
      }
    }
    return list;
  }

  async function getOrCreateRoom(boardId: string): Promise<RoomState> {
    const existing = rooms.get(boardId);
    if (existing) return existing;
    const inflight = roomLoading.get(boardId);
    if (inflight) return inflight;

    const promise = (async () => {
      const room: RoomState = {
        boardId,
        clients: new Set(),
        remoteCursors: new Map(),
        unsubscribeDoc: () => {},
        unsubscribeEvents: () => {},
        unsubscribePresence: () => {},
      };

      const { unsubscribe } = await docs.subscribeUpdates(boardId, (update) => {
        // Fan out every Yjs update (from local WS, REST API, AI worker, version restore, or Redis)
        const frame = encodeBinaryFrame(WS_MSG_SYNC_UPDATE, update);
        broadcastBinary(room, frame);
      });
      room.unsubscribeDoc = unsubscribe;

      room.unsubscribeEvents = await bus.subscribe(boardEventChannel(boardId), (raw) => {
        try {
          const parsed = JSON.parse(raw) as { event: string; payload: Record<string, unknown> };
          broadcastJson(room, { type: 'event', event: parsed.event, payload: parsed.payload });
        } catch {
          // ignore malformed bus event
        }
      });

      room.unsubscribePresence = await bus.subscribe(boardPresenceChannel(boardId), (raw) => {
        try {
          const parsed = JSON.parse(raw) as {
            instanceId: string;
            kind: 'cursor' | 'leave';
            cursor?: PresenceCursor;
            userId?: string;
          };
          if (parsed.instanceId === config.instanceId) return;
          if (parsed.kind === 'cursor' && parsed.cursor) {
            room.remoteCursors.set(parsed.cursor.userId, parsed.cursor);
            broadcastJson(room, { type: 'cursor', cursor: parsed.cursor });
          } else if (parsed.kind === 'leave' && parsed.userId) {
            room.remoteCursors.delete(parsed.userId);
            broadcastJson(room, { type: 'cursor_leave', userId: parsed.userId });
          }
        } catch {
          // ignore malformed presence msg
        }
      });

      rooms.set(boardId, room);
      return room;
    })().finally(() => {
      roomLoading.delete(boardId);
    });

    roomLoading.set(boardId, promise);
    return promise;
  }

  function cleanupRoomIfEmpty(room: RoomState) {
    if (room.clients.size > 0) return;
    room.unsubscribeDoc();
    room.unsubscribeEvents();
    room.unsubscribePresence();
    rooms.delete(room.boardId);
  }

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/ws', 'http://localhost');
        const boardId = url.searchParams.get('boardId') ?? '';
        const queryToken = url.searchParams.get('token');
        const shareToken = url.searchParams.get('shareToken');
        const headerToken = extractBearerToken(
          typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
        );
        const token = headerToken ?? queryToken ?? null;

        if (!boardId) {
          ws.close(4400, 'Missing boardId');
          return;
        }

        const payload = token ? verifyToken(token, config.jwtSecret) : null;
        if (payload?.sid) {
          const validSession = await repo.isSessionValid(payload.sid);
          if (!validSession) {
            ws.close(4401, 'Session revoked');
            return;
          }
        }

        const access = await repo.resolveBoardAccess(boardId, payload, shareToken);
        if (!access) {
          ws.close(4403, 'Forbidden');
          return;
        }

        const room = await getOrCreateRoom(boardId);
        const managed = await docs.getOrLoad(boardId);

        const client: RoomClient = {
          ws,
          userId: access.userId,
          userName: access.userName,
          userColor: access.userColor,
          role: access.role,
          cursor: {
            userId: access.userId,
            name: access.userName,
            color: access.userColor,
            role: access.role,
            x: 0,
            y: 0,
            selectedIds: [],
            lastSeen: Date.now(),
          },
        };
        room.clients.add(client);

        // Send metadata + current presence snapshot
        ws.send(
          JSON.stringify({
            type: 'connected',
            boardId,
            role: access.role,
            userId: access.userId,
            userName: access.userName,
            userColor: access.userColor,
            instanceId: config.instanceId,
            presence: collectPresence(room),
          }),
        );

        // Send authoritative full Yjs state on connect
        const initialState = Y.encodeStateAsUpdate(managed.doc);
        ws.send(encodeBinaryFrame(WS_MSG_SYNC_UPDATE, initialState));

        // Announce join to others
        broadcastJson(room, { type: 'cursor', cursor: client.cursor }, ws);
        void bus.publish(
          boardPresenceChannel(boardId),
          JSON.stringify({ instanceId: config.instanceId, kind: 'cursor', cursor: client.cursor }),
        );

        ws.on('message', (data, isBinary) => {
          if (isBinary) {
            const bytes =
              data instanceof Buffer
                ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                : data instanceof ArrayBuffer
                  ? new Uint8Array(data)
                  : new Uint8Array(Buffer.concat(data as Buffer[]));
            if (bytes.byteLength < 1) return;
            const tag = bytes[0];
            const body = bytes.subarray(1);

            if (tag === WS_MSG_REQUEST_DIFF || tag === WS_MSG_SYNC_STEP1) {
              try {
                const diff =
                  body.byteLength > 0
                    ? Y.encodeStateAsUpdate(managed.doc, body)
                    : Y.encodeStateAsUpdate(managed.doc);
                ws.send(encodeBinaryFrame(WS_MSG_SYNC_UPDATE, diff));
              } catch {
                // fallback to full state if client SV is empty/malformed
                ws.send(encodeBinaryFrame(WS_MSG_SYNC_UPDATE, Y.encodeStateAsUpdate(managed.doc)));
              }
              return;
            }

            if (tag === WS_MSG_CLIENT_UPDATE) {
              // Strictly enforce server-side edit permission on EVERY CRDT update frame
              if (!canEdit(client.role)) {
                ws.send(
                  JSON.stringify({
                    type: 'error',
                    code: 'FORBIDDEN',
                    message: `Role "${client.role}" cannot modify board objects.`,
                  }),
                );
                return;
              }
              if (body.byteLength > 0) {
                void docs.applyClientUpdate(boardId, body, client.userId).catch((err) => {
                  console.error(`[Realtime] failed to apply client update:`, err);
                  ws.send(
                    JSON.stringify({
                      type: 'error',
                      code: 'SYNC_ERROR',
                      message: 'Failed to apply CRDT update.',
                    }),
                  );
                });
              }
            }
            return;
          }

          // Text JSON frames (cursor, ping, etc.)
          try {
            const msg = JSON.parse(data.toString()) as Record<string, unknown>;
            if (msg.type === 'ping') {
              ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
              return;
            }
            if (msg.type === 'cursor') {
              client.cursor = {
                userId: client.userId,
                name: client.userName,
                color: client.userColor,
                role: client.role,
                x: typeof msg.x === 'number' && Number.isFinite(msg.x) ? msg.x : client.cursor.x,
                y: typeof msg.y === 'number' && Number.isFinite(msg.y) ? msg.y : client.cursor.y,
                selectedIds: Array.isArray(msg.selectedIds)
                  ? msg.selectedIds.filter((s): s is string => typeof s === 'string').slice(0, 100)
                  : [],
                lastSeen: Date.now(),
              };
              broadcastJson(room, { type: 'cursor', cursor: client.cursor }, ws);
              void bus.publish(
                boardPresenceChannel(boardId),
                JSON.stringify({
                  instanceId: config.instanceId,
                  kind: 'cursor',
                  cursor: client.cursor,
                }),
              );
            }
          } catch {
            // ignore invalid JSON
          }
        });

        ws.on('close', () => {
          room.clients.delete(client);
          broadcastJson(room, { type: 'cursor_leave', userId: client.userId });
          void bus.publish(
            boardPresenceChannel(boardId),
            JSON.stringify({
              instanceId: config.instanceId,
              kind: 'leave',
              userId: client.userId,
            }),
          );
          cleanupRoomIfEmpty(room);
        });
      } catch (err) {
        console.error('[Realtime] connection error:', err);
        try {
          ws.close(1011, 'Internal server error');
        } catch {
          // ignore
        }
      }
    })();
  });

  return {
    wss,
    httpServer: ownServer ? httpServer : undefined,
    getRoomClientCount: (boardId: string) => rooms.get(boardId)?.clients.size ?? 0,
    close: async () => {
      for (const room of rooms.values()) {
        for (const c of room.clients) {
          c.ws.close(1001, 'Server shutting down');
        }
        room.unsubscribeDoc();
        room.unsubscribeEvents();
        room.unsubscribePresence();
      }
      rooms.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      if (ownServer) {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    },
  };
}
