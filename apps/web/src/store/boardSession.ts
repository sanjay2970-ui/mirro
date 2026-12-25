import * as Y from 'yjs';
import {
  canEdit,
  createBoardDoc,
  createUserUndoManager,
  deleteObjectsInDoc,
  listObjects,
  makeUserOrigin,
  patchObjectInDoc,
  upsertObjectInDoc,
  type BoardObject,
  type PresenceCursor,
  type Role,
} from '@mirro/shared';
import { getWsUrl, resolveAuthToken } from '../api/client';

const WS_MSG_SYNC_UPDATE = 0x02;
const WS_MSG_CLIENT_UPDATE = 0x03;
const WS_MSG_REQUEST_DIFF = 0x04;

function encodeBinary(tag: number, payload: Uint8Array): Uint8Array {
  const buf = new Uint8Array(1 + payload.byteLength);
  buf[0] = tag;
  buf.set(payload, 1);
  return buf;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface BoardEventListener {
  (event: string, payload: Record<string, unknown>): void;
}

/**
 * Owns the client-side authoritative Yjs document, per-user UndoManager,
 * offline localStorage persistence, WebSocket sync, and live cursor presence.
 * Keeps high-frequency canvas updates outside React state for 2,000+ object FPS.
 */
export class BoardSessionController {
  public readonly doc: Y.Doc;
  public readonly undoManager: Y.UndoManager;
  public readonly userOrigin: string;
  public readonly cursors = new Map<string, PresenceCursor>();

  private ws: WebSocket | null = null;
  private closed = false;
  private reconnectTimer: number | null = null;
  private reconnectDelay = 600;
  private dirty = true;
  private cachedObjects: BoardObject[] = [];
  private cachedById = new Map<string, BoardObject>();
  private stateListeners = new Set<() => void>();
  private canvasListeners = new Set<() => void>();
  private presenceListeners = new Set<() => void>();
  private eventListeners = new Set<BoardEventListener>();
  private storageKey: string;
  private pendingPersistTimer: number | null = null;
  private lastCursorSentAt = 0;

  public connectionState: ConnectionState = 'connecting';
  public hasSyncedOnce = false;
  public lastError: string | null = null;
  public role: Role;
  public userId: string;
  public userName: string;
  public userColor: string;
  public undoAiCallback: (() => Promise<boolean>) | null = null;

  constructor(
    public readonly boardId: string,
    opts: {
      role: Role;
      userId: string;
      userName: string;
      userColor: string;
      token?: string | null;
      shareToken?: string | null;
    },
    private auth: { token?: string | null; shareToken?: string | null },
  ) {
    this.role = opts.role;
    this.userId = opts.userId;
    this.userName = opts.userName;
    this.userColor = opts.userColor;
    this.storageKey = `mirro_doc_cache_${boardId}`;
    this.userOrigin = makeUserOrigin(opts.userId, 'local');

    this.doc = createBoardDoc();
    this.undoManager = createUserUndoManager(this.doc, this.userOrigin);

    // Hydrate offline cached Yjs doc state if available
    try {
      const cached = localStorage.getItem(this.storageKey);
      if (cached) {
        Y.applyUpdate(this.doc, base64ToUint8(cached), 'cache-hydrate');
      }
    } catch {
      // ignore corrupted cache
    }

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.dirty = true;
      this.notifyCanvas();
      this.scheduleCacheSave();

      // Forward ONLY local user edits over WebSocket (and only if role allows editing)
      if (origin === this.userOrigin && canEdit(this.role)) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(encodeBinary(WS_MSG_CLIENT_UPDATE, update));
        }
      }
    });

    this.connect();
  }

  private scheduleCacheSave() {
    if (this.pendingPersistTimer !== null) return;
    this.pendingPersistTimer = window.setTimeout(() => {
      this.pendingPersistTimer = null;
      try {
        // Keep cache reasonable (< 3MB)
        const state = Y.encodeStateAsUpdate(this.doc);
        if (state.byteLength < 3_000_000) {
          localStorage.setItem(this.storageKey, uint8ToBase64(state));
        }
      } catch {
        // ignore quota errors
      }
    }, 800);
  }

  private connect() {
    if (this.closed) return;
    const effectiveToken = resolveAuthToken(this.auth.token, this.auth.shareToken);
    const url = getWsUrl(this.boardId, effectiveToken, this.auth.shareToken);
    this.connectionState = this.hasSyncedOnce ? 'reconnecting' : 'connecting';
    this.notifyState();

    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.closed) {
        ws.close();
        return;
      }
      this.connectionState = 'connected';
      this.lastError = null;
      this.reconnectDelay = 600;
      this.notifyState();

      // On reconnect (offline merge!), exchange state vectors so both sides merge seamlessly
      if (this.hasSyncedOnce) {
        const sv = Y.encodeStateVector(this.doc);
        ws.send(encodeBinary(WS_MSG_REQUEST_DIFF, sv));
        if (canEdit(this.role)) {
          const full = Y.encodeStateAsUpdate(this.doc);
          if (full.byteLength > 0) {
            ws.send(encodeBinary(WS_MSG_CLIENT_UPDATE, full));
          }
        }
      }
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as Record<string, unknown>;
          if (msg.type === 'connected') {
            if (Array.isArray(msg.presence)) {
              this.cursors.clear();
              for (const p of msg.presence as PresenceCursor[]) {
                if (p.userId !== this.userId) this.cursors.set(p.userId, p);
              }
              this.notifyPresence();
            }
          } else if (msg.type === 'cursor' && msg.cursor) {
            const c = msg.cursor as PresenceCursor;
            if (c.userId !== this.userId) {
              this.cursors.set(c.userId, c);
              this.notifyPresence();
              this.notifyCanvas();
            }
          } else if (msg.type === 'cursor_leave' && typeof msg.userId === 'string') {
            this.cursors.delete(msg.userId);
            this.notifyPresence();
            this.notifyCanvas();
          } else if (msg.type === 'event' && typeof msg.event === 'string') {
            const payload = (msg.payload as Record<string, unknown>) ?? {};
            for (const fn of this.eventListeners) fn(msg.event, payload);
          } else if (msg.type === 'error' && typeof msg.message === 'string') {
            this.lastError = msg.message;
            this.notifyState();
          }
        } catch {
          // ignore invalid json
        }
        return;
      }

      if (ev.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(ev.data);
        if (bytes.byteLength < 1) return;
        const tag = bytes[0];
        const body = bytes.subarray(1);
        if (tag === WS_MSG_SYNC_UPDATE && body.byteLength > 0) {
          Y.applyUpdate(this.doc, body, 'remote-ws');
          this.hasSyncedOnce = true;
          this.notifyState();
        }
      }
    };

    ws.onclose = (ev) => {
      if (this.closed) return;
      if (ev.code === 4401 || ev.code === 4403) {
        this.connectionState = 'offline';
        this.lastError = ev.code === 4401 ? 'Authentication expired.' : 'Access denied.';
        this.notifyState();
        return;
      }
      this.connectionState = 'reconnecting';
      this.notifyState();
      const delay = this.reconnectDelay;
      this.reconnectDelay = Math.min(8000, this.reconnectDelay * 1.5);
      this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  }

  public getObjects(): BoardObject[] {
    if (this.dirty) {
      this.cachedObjects = listObjects(this.doc);
      this.cachedById = new Map(this.cachedObjects.map((o) => [o.id, o]));
      this.dirty = false;
    }
    return this.cachedObjects;
  }

  public getObjectMap(): Map<string, BoardObject> {
    if (this.dirty) this.getObjects();
    return this.cachedById;
  }

  public createObject(obj: BoardObject): BoardObject {
    if (!canEdit(this.role)) return obj;
    return upsertObjectInDoc(
      this.doc,
      { ...obj, createdBy: this.userId, updatedBy: this.userId },
      this.userOrigin,
    );
  }

  public patchObject(id: string, patch: Partial<BoardObject>): BoardObject | null {
    if (!canEdit(this.role)) return null;
    return patchObjectInDoc(this.doc, id, { ...patch, updatedBy: this.userId }, this.userOrigin);
  }

  public patchMany(patches: Array<{ id: string; patch: Partial<BoardObject> }>): void {
    if (!canEdit(this.role) || patches.length === 0) return;
    this.doc.transact(() => {
      for (const item of patches) {
        patchObjectInDoc(
          this.doc,
          item.id,
          { ...item.patch, updatedBy: this.userId },
          this.userOrigin,
        );
      }
    }, this.userOrigin);
  }

  public deleteObjects(ids: string[]): number {
    if (!canEdit(this.role) || ids.length === 0) return 0;
    return deleteObjectsInDoc(this.doc, ids, this.userOrigin);
  }

  public canUndo(): boolean {
    return this.undoManager.undoStack.length > 0;
  }

  public canRedo(): boolean {
    return this.undoManager.redoStack.length > 0;
  }

  public async undo(): Promise<void> {
    if (!canEdit(this.role)) return;
    if (this.undoManager.undoStack.length > 0) {
      this.undoManager.undo();
      return;
    }
    if (this.undoAiCallback) {
      await this.undoAiCallback();
    }
  }

  public redo(): void {
    if (!canEdit(this.role)) return;
    this.undoManager.redo();
  }

  public sendCursor(x: number, y: number, selectedIds: string[] = []): void {
    const now = performance.now();
    if (now - this.lastCursorSentAt < 40) return;
    this.lastCursorSentAt = now;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'cursor', x, y, selectedIds }));
    }
  }

  public onState(fn: () => void): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  public onCanvas(fn: () => void): () => void {
    this.canvasListeners.add(fn);
    return () => this.canvasListeners.delete(fn);
  }

  public onPresence(fn: () => void): () => void {
    this.presenceListeners.add(fn);
    return () => this.presenceListeners.delete(fn);
  }

  public onEvent(fn: BoardEventListener): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  private notifyState() {
    for (const fn of this.stateListeners) fn();
  }

  private notifyCanvas() {
    for (const fn of this.canvasListeners) fn();
  }

  private notifyPresence() {
    for (const fn of this.presenceListeners) fn();
  }

  public destroy() {
    this.closed = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    if (this.pendingPersistTimer !== null) clearTimeout(this.pendingPersistTimer);
    this.ws?.close();
    this.undoManager.destroy();
    this.doc.destroy();
    this.stateListeners.clear();
    this.canvasListeners.clear();
    this.presenceListeners.clear();
    this.eventListeners.clear();
  }
}
