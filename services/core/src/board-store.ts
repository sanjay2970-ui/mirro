import * as Y from 'yjs';
import {
  applyAiOperations,
  createBoardDoc,
  deleteObjectsInDoc,
  getObject,
  listObjects,
  makeUserOrigin,
  patchObjectInDoc,
  replaceAllObjectsInDoc,
  revertAiOperations,
  upsertObjectInDoc,
  type AIOperation,
  type AIOperationInverse,
  type BoardObject,
  type BoardVersion,
} from '@mirro/shared';
import { newId } from './auth.js';
import type { MessageBus } from './bus.js';
import { toUint8Array, type DbClient } from './db.js';

export const AI_JOB_QUEUE = 'mirro:ai:jobs';

export function boardUpdateChannel(boardId: string): string {
  return `mirro:board:${boardId}:updates`;
}

export function boardEventChannel(boardId: string): string {
  return `mirro:board:${boardId}:events`;
}

export interface BoardUpdateMessage {
  boardId: string;
  updateBase64: string;
  instanceId: string;
  seq: number;
  authorId?: string;
}

export interface BoardEventMessage {
  boardId: string;
  event: string;
  payload: Record<string, unknown>;
}

interface ManagedBoard {
  boardId: string;
  doc: Y.Doc;
  lastSeq: number;
  updatesSinceCompact: number;
  persistChain: Promise<void>;
  unsubscribeBus: () => void;
  listeners: Set<(update: Uint8Array, origin: unknown) => void>;
  compacting: boolean;
  lastUsedAt: number;
}

export interface BoardDocManagerOptions {
  instanceId: string;
  compactEveryUpdates?: number;
  compactIntervalMs?: number;
}

/**
 * Authoritative CRDT document manager for Mirro boards.
 *
 * Guarantees:
 * - Single-flight loading from PostgreSQL snapshot + incremental updates
 * - Append-only durable binary Yjs update log with monotonic seq numbers
 * - Safe snapshot compaction using sequence watermarks (no lost concurrent edits)
 * - Cross-instance fan-out via Redis/InMemory pub/sub
 * - Unified document path for WebSocket edits, REST API mutations, AI results, and version restores
 */
export class BoardDocManager {
  private boards = new Map<string, ManagedBoard>();
  private loading = new Map<string, Promise<ManagedBoard>>();
  private compactEveryUpdates: number;
  private instanceId: string;
  private compactTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private db: DbClient,
    private bus: MessageBus,
    options: BoardDocManagerOptions,
  ) {
    this.instanceId = options.instanceId;
    this.compactEveryUpdates = options.compactEveryUpdates ?? 50;
    const interval = options.compactIntervalMs ?? 60000;
    if (interval > 0) {
      this.compactTimer = setInterval(() => {
        void this.compactAllDue();
      }, interval);
      this.compactTimer.unref?.();
    }
  }

  async getOrLoad(boardId: string): Promise<ManagedBoard> {
    const existing = this.boards.get(boardId);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    const inflight = this.loading.get(boardId);
    if (inflight) return inflight;

    const promise = this.loadBoard(boardId).finally(() => {
      this.loading.delete(boardId);
    });
    this.loading.set(boardId, promise);
    return promise;
  }

  private async loadBoard(boardId: string): Promise<ManagedBoard> {
    const doc = createBoardDoc();
    let lastSeq = 0;

    // 1. Load latest binary snapshot
    const snapRes = await this.db.query<{ snapshot: unknown; last_seq: string | number }>(
      `SELECT snapshot, last_seq FROM board_snapshots WHERE board_id = $1`,
      [boardId],
    );
    if (snapRes.rows.length > 0) {
      const snapBytes = toUint8Array(snapRes.rows[0].snapshot);
      if (snapBytes.byteLength > 0) {
        Y.applyUpdate(doc, snapBytes, 'hydrate');
      }
      lastSeq = Number(snapRes.rows[0].last_seq) || 0;
    }

    // 2. Replay append-only incremental updates after snapshot watermark
    const updRes = await this.db.query<{ seq: string | number; update_data: unknown }>(
      `SELECT seq, update_data FROM board_updates WHERE board_id = $1 AND seq > $2 ORDER BY seq ASC`,
      [boardId, lastSeq],
    );
    for (const row of updRes.rows) {
      const bytes = toUint8Array(row.update_data);
      if (bytes.byteLength > 0) {
        Y.applyUpdate(doc, bytes, 'hydrate');
      }
      const seqNum = Number(row.seq);
      if (seqNum > lastSeq) lastSeq = seqNum;
    }

    const managed: ManagedBoard = {
      boardId,
      doc,
      lastSeq,
      updatesSinceCompact: updRes.rows.length,
      persistChain: Promise.resolve(),
      unsubscribeBus: () => {},
      listeners: new Set(),
      compacting: false,
      lastUsedAt: Date.now(),
    };

    // 3. Subscribe to cross-instance updates from Redis / EventBus
    managed.unsubscribeBus = await this.bus.subscribe(
      boardUpdateChannel(boardId),
      (raw) => {
        if (this.closed) return;
        try {
          const msg = JSON.parse(raw) as BoardUpdateMessage;
          if (msg.instanceId === this.instanceId) return;
          const bytes = new Uint8Array(Buffer.from(msg.updateBase64, 'base64'));
          if (msg.seq > managed.lastSeq) {
            managed.lastSeq = msg.seq;
          }
          Y.applyUpdate(managed.doc, bytes, 'remote-bus');
        } catch (err) {
          console.error(`[BoardDocManager] failed to apply remote update on ${boardId}:`, err);
        }
      },
    );

    // 4. Listen for Yjs document updates (both local/API/AI and remote-bus)
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      managed.lastUsedAt = Date.now();
      // Always notify local WS subscribers immediately
      for (const listener of managed.listeners) {
        try {
          listener(update, origin);
        } catch (err) {
          console.error(`[BoardDocManager] listener error on ${boardId}:`, err);
        }
      }

      // Skip re-persisting/re-broadcasting hydrated or remote-bus updates
      if (origin === 'hydrate' || origin === 'remote-bus') return;

      const copy = new Uint8Array(update);
      const source = typeof origin === 'string' ? origin : 'ws';
      const authorId =
        typeof origin === 'string' && origin.startsWith('user:')
          ? origin.split(':')[1] || null
          : null;

      managed.persistChain = managed.persistChain
        .then(async () => {
          const insertRes = await this.db.query<{ seq: string | number }>(
            `INSERT INTO board_updates (board_id, update_data, author_id, source)
             VALUES ($1, $2, $3, $4)
             RETURNING seq`,
            [boardId, copy, authorId, source],
          );
          const seq = Number(insertRes.rows[0]?.seq ?? 0);
          if (seq > managed.lastSeq) managed.lastSeq = seq;
          managed.updatesSinceCompact += 1;

          await this.db.query(`UPDATE boards SET updated_at = NOW() WHERE id = $1`, [boardId]);

          const msg: BoardUpdateMessage = {
            boardId,
            updateBase64: Buffer.from(copy).toString('base64'),
            instanceId: this.instanceId,
            seq,
            authorId: authorId ?? undefined,
          };
          await this.bus.publish(boardUpdateChannel(boardId), JSON.stringify(msg));

          if (managed.updatesSinceCompact >= this.compactEveryUpdates && !managed.compacting) {
            void this.compactBoard(boardId);
          }
        })
        .catch((err) => {
          console.error(`[BoardDocManager] failed to persist update for ${boardId}:`, err);
        });
    });

    this.boards.set(boardId, managed);
    return managed;
  }

  async subscribeUpdates(
    boardId: string,
    listener: (update: Uint8Array, origin: unknown) => void,
  ): Promise<{ doc: Y.Doc; unsubscribe: () => void }> {
    const managed = await this.getOrLoad(boardId);
    managed.listeners.add(listener);
    return {
      doc: managed.doc,
      unsubscribe: () => {
        managed.listeners.delete(listener);
      },
    };
  }

  async flushBoard(boardId: string): Promise<void> {
    const managed = this.boards.get(boardId);
    if (!managed) return;
    await managed.persistChain;
  }

  async applyClientUpdate(boardId: string, update: Uint8Array, userId: string): Promise<void> {
    const managed = await this.getOrLoad(boardId);
    Y.applyUpdate(managed.doc, update, makeUserOrigin(userId, 'ws'));
    await managed.persistChain;
  }

  async getObjects(boardId: string): Promise<BoardObject[]> {
    const managed = await this.getOrLoad(boardId);
    return listObjects(managed.doc);
  }

  async getObjectById(boardId: string, id: string): Promise<BoardObject | null> {
    const managed = await this.getOrLoad(boardId);
    return getObject(managed.doc, id);
  }

  async createObject(
    boardId: string,
    input: Omit<BoardObject, 'id'> & { id?: string },
    authorId: string,
  ): Promise<BoardObject> {
    const managed = await this.getOrLoad(boardId);
    const id = input.id ?? newId('obj');
    const created = upsertObjectInDoc(
      managed.doc,
      {
        ...input,
        id,
        createdBy: authorId,
        updatedBy: authorId,
      },
      makeUserOrigin(authorId, 'api'),
    );
    await managed.persistChain;
    return created;
  }

  async patchObject(
    boardId: string,
    id: string,
    patch: Partial<BoardObject>,
    authorId: string,
  ): Promise<BoardObject | null> {
    const managed = await this.getOrLoad(boardId);
    const updated = patchObjectInDoc(
      managed.doc,
      id,
      { ...patch, updatedBy: authorId },
      makeUserOrigin(authorId, 'api'),
    );
    if (updated) {
      await managed.persistChain;
    }
    return updated;
  }

  async deleteObject(boardId: string, id: string, authorId: string): Promise<boolean> {
    const managed = await this.getOrLoad(boardId);
    const count = deleteObjectsInDoc(managed.doc, [id], makeUserOrigin(authorId, 'api'));
    if (count > 0) {
      await managed.persistChain;
      return true;
    }
    return false;
  }

  async seedObjects(boardId: string, objects: BoardObject[], authorId: string): Promise<void> {
    if (objects.length === 0) return;
    const managed = await this.getOrLoad(boardId);
    managed.doc.transact(() => {
      for (const obj of objects) {
        upsertObjectInDoc(managed.doc, obj, makeUserOrigin(authorId, 'template'));
      }
    }, makeUserOrigin(authorId, 'template'));
    await managed.persistChain;
  }

  async applyAiResult(
    boardId: string,
    jobId: string,
    operations: AIOperation[],
    initiatingUserId: string,
  ): Promise<AIOperationInverse> {
    const managed = await this.getOrLoad(boardId);
    const origin = makeUserOrigin(initiatingUserId, `ai:${jobId}`);
    const inverse = applyAiOperations(managed.doc, jobId, operations, origin, initiatingUserId);
    await managed.persistChain;
    return inverse;
  }

  async undoAiJob(
    boardId: string,
    jobId: string,
    inverse: AIOperationInverse,
    userId: string,
  ): Promise<void> {
    const managed = await this.getOrLoad(boardId);
    const origin = makeUserOrigin(userId, `ai-undo:${jobId}`);
    revertAiOperations(managed.doc, inverse, origin);
    await managed.persistChain;
  }

  /**
   * Safe snapshot compaction using sequence watermarks.
   *
   * 1. Flush any queued local writes so we have an accurate watermark seq.
   * 2. Capture the watermark seq and reconstruct a pure snapshot strictly up to
   *    that watermark from (existing snapshot + updates WHERE seq <= watermarkSeq).
   *    Rebuilding from DB guarantees concurrent updates from OTHER instances or
   *    in-flight local writes with seq > watermarkSeq are NEVER dropped or wrongly marked compacted.
   * 3. Upsert board_snapshots with last_seq = watermarkSeq and delete compacted rows
   *    with seq <= watermarkSeq inside a single DB transaction.
   */
  async compactBoard(boardId: string): Promise<{ seq: number; objectCount: number; pruned: number }> {
    const managed = await this.getOrLoad(boardId);
    if (managed.compacting) {
      return { seq: managed.lastSeq, objectCount: listObjects(managed.doc).length, pruned: 0 };
    }
    managed.compacting = true;
    try {
      await managed.persistChain;

      return await this.db.transaction(async (tx) => {
        const snapRes = await tx.query<{ snapshot: unknown; last_seq: string | number }>(
          `SELECT snapshot, last_seq FROM board_snapshots WHERE board_id = $1`,
          [boardId],
        );
        const baseDoc = createBoardDoc();
        let baseSeq = 0;
        if (snapRes.rows.length > 0) {
          const bytes = toUint8Array(snapRes.rows[0].snapshot);
          if (bytes.byteLength > 0) Y.applyUpdate(baseDoc, bytes, 'compact');
          baseSeq = Number(snapRes.rows[0].last_seq) || 0;
        }

        const maxRes = await tx.query<{ max_seq: string | number | null }>(
          `SELECT MAX(seq) AS max_seq FROM board_updates WHERE board_id = $1`,
          [boardId],
        );
        const watermarkSeq = Math.max(baseSeq, Number(maxRes.rows[0]?.max_seq ?? 0));

        const updRes = await tx.query<{ seq: string | number; update_data: unknown }>(
          `SELECT seq, update_data FROM board_updates
           WHERE board_id = $1 AND seq > $2 AND seq <= $3
           ORDER BY seq ASC`,
          [boardId, baseSeq, watermarkSeq],
        );

        for (const row of updRes.rows) {
          const bytes = toUint8Array(row.update_data);
          if (bytes.byteLength > 0) Y.applyUpdate(baseDoc, bytes, 'compact');
        }

        const compacted = Y.encodeStateAsUpdate(baseDoc);
        const objectCount = listObjects(baseDoc).length;

        await tx.query(
          `INSERT INTO board_snapshots (board_id, snapshot, last_seq, object_count, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (board_id) DO UPDATE
           SET snapshot = EXCLUDED.snapshot,
               last_seq = EXCLUDED.last_seq,
               object_count = EXCLUDED.object_count,
               updated_at = NOW()`,
          [boardId, compacted, watermarkSeq, objectCount],
        );

        const delRes = await tx.query(
          `DELETE FROM board_updates WHERE board_id = $1 AND seq <= $2`,
          [boardId, watermarkSeq],
        );

        managed.updatesSinceCompact = 0;
        return { seq: watermarkSeq, objectCount, pruned: delRes.rowCount };
      });
    } finally {
      managed.compacting = false;
    }
  }

  private async compactAllDue(): Promise<void> {
    if (this.closed) return;
    for (const managed of this.boards.values()) {
      if (managed.updatesSinceCompact > 0 && !managed.compacting) {
        try {
          await this.compactBoard(managed.boardId);
        } catch (err) {
          console.error(`[BoardDocManager] periodic compaction failed for ${managed.boardId}:`, err);
        }
      }
    }
  }

  async createVersion(
    boardId: string,
    label: string,
    authorId: string | null,
    authorName: string,
  ): Promise<BoardVersion> {
    const managed = await this.getOrLoad(boardId);
    await managed.persistChain;
    const snapshot = Y.encodeStateAsUpdate(managed.doc);
    const objectCount = listObjects(managed.doc).length;
    const id = newId('ver');

    const res = await this.db.query<{ created_at: string }>(
      `INSERT INTO board_versions (id, board_id, label, snapshot, seq, object_count, byte_size, author_id, author_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING created_at`,
      [
        id,
        boardId,
        label,
        snapshot,
        managed.lastSeq,
        objectCount,
        snapshot.byteLength,
        authorId,
        authorName,
      ],
    );

    return {
      id,
      boardId,
      label,
      authorId,
      authorName,
      objectCount,
      byteSize: snapshot.byteLength,
      seq: managed.lastSeq,
      createdAt: new Date(res.rows[0].created_at).toISOString(),
    };
  }

  async listVersions(boardId: string): Promise<BoardVersion[]> {
    const res = await this.db.query<{
      id: string;
      board_id: string;
      label: string;
      seq: string | number;
      object_count: number;
      byte_size: number;
      author_id: string | null;
      author_name: string;
      created_at: string;
    }>(
      `SELECT id, board_id, label, seq, object_count, byte_size, author_id, author_name, created_at
       FROM board_versions
       WHERE board_id = $1
       ORDER BY created_at DESC`,
      [boardId],
    );

    return res.rows.map((r) => ({
      id: r.id,
      boardId: r.board_id,
      label: r.label,
      authorId: r.author_id,
      authorName: r.author_name,
      objectCount: r.object_count,
      byteSize: r.byte_size,
      seq: Number(r.seq),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async restoreVersion(
    boardId: string,
    versionId: string,
    authorId: string,
    authorName: string,
  ): Promise<{ restoredVersion: BoardVersion; checkpointVersion: BoardVersion }> {
    const res = await this.db.query<{
      id: string;
      label: string;
      snapshot: unknown;
      seq: string | number;
      object_count: number;
      byte_size: number;
      author_id: string | null;
      author_name: string;
      created_at: string;
    }>(
      `SELECT id, label, snapshot, seq, object_count, byte_size, author_id, author_name, created_at
       FROM board_versions
       WHERE id = $1 AND board_id = $2`,
      [versionId, boardId],
    );
    if (res.rows.length === 0) {
      throw new Error('Version not found');
    }

    const row = res.rows[0];
    const targetDoc = createBoardDoc();
    const bytes = toUint8Array(row.snapshot);
    if (bytes.byteLength > 0) {
      Y.applyUpdate(targetDoc, bytes, 'restore-read');
    }
    const targetObjects = listObjects(targetDoc);

    // Apply restore as a normal CRDT transaction so all connected clients sync immediately
    const managed = await this.getOrLoad(boardId);
    replaceAllObjectsInDoc(managed.doc, targetObjects, makeUserOrigin(authorId, 'restore'));
    await managed.persistChain;

    const checkpointVersion = await this.createVersion(
      boardId,
      `Restored: ${row.label}`,
      authorId,
      authorName,
    );

    await this.publishEvent(boardId, 'version_restored', {
      versionId,
      label: row.label,
      restoredBy: authorName,
      objectCount: targetObjects.length,
    });

    return {
      restoredVersion: {
        id: row.id,
        boardId,
        label: row.label,
        authorId: row.author_id,
        authorName: row.author_name,
        objectCount: row.object_count,
        byteSize: row.byte_size,
        seq: Number(row.seq),
        createdAt: new Date(row.created_at).toISOString(),
      },
      checkpointVersion,
    };
  }

  async publishEvent(
    boardId: string,
    event: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const msg: BoardEventMessage = { boardId, event, payload };
    await this.bus.publish(boardEventChannel(boardId), JSON.stringify(msg));
  }

  /**
   * Drops in-memory doc cache (useful in tests simulating a full server restart).
   */
  async evictBoard(boardId: string): Promise<void> {
    const managed = this.boards.get(boardId);
    if (!managed) return;
    await managed.persistChain;
    managed.unsubscribeBus();
    managed.doc.destroy();
    this.boards.delete(boardId);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.compactTimer) {
      clearInterval(this.compactTimer);
      this.compactTimer = null;
    }
    for (const managed of this.boards.values()) {
      await managed.persistChain;
      managed.unsubscribeBus();
      managed.doc.destroy();
    }
    this.boards.clear();
  }
}
