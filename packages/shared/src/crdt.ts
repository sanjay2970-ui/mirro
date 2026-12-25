import * as Y from 'yjs';
import type {
  AIOperation,
  AIOperationInverse,
  BoardObject,
  EvalObjectDTO,
  ObjectType,
} from './types.js';

export const OBJECTS_MAP_KEY = 'objects';
export const META_MAP_KEY = 'meta';

export const DEFAULT_COLORS: Record<ObjectType, { fill: string; stroke: string; color: string }> = {
  sticky: { fill: '#FEF08A', stroke: '#EAB308', color: '#1F2937' },
  rect: { fill: '#FFFFFF', stroke: '#4F46E5', color: '#1E293B' },
  ellipse: { fill: '#EEF2FF', stroke: '#6366F1', color: '#1E293B' },
  text: { fill: 'transparent', stroke: 'transparent', color: '#0F172A' },
  connector: { fill: 'transparent', stroke: '#475569', color: '#334155' },
  frame: { fill: '#F8FAFC', stroke: '#94A3B8', color: '#334155' },
};

export function createBoardDoc(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap(OBJECTS_MAP_KEY);
  doc.getMap(META_MAP_KEY);
  return doc;
}

export function getObjectsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>(OBJECTS_MAP_KEY);
}

export function getMetaMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>(META_MAP_KEY);
}

export function makeUserOrigin(userId: string, scope = 'edit'): string {
  return `user:${userId}:${scope}`;
}

export function isUserOrigin(origin: unknown, userId: string): boolean {
  return typeof origin === 'string' && origin.startsWith(`user:${userId}:`);
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function readYObject(id: string, yObj: Y.Map<unknown>): BoardObject {
  const rawType = yObj.get('type');
  const type: ObjectType =
    rawType === 'sticky' ||
    rawType === 'rect' ||
    rawType === 'ellipse' ||
    rawType === 'text' ||
    rawType === 'connector' ||
    rawType === 'frame'
      ? rawType
      : 'sticky';

  const defaults = DEFAULT_COLORS[type];
  const obj: BoardObject = {
    id,
    type,
    x: asNumber(yObj.get('x'), 0),
    y: asNumber(yObj.get('y'), 0),
    w: asNumber(yObj.get('w'), type === 'text' ? 180 : 200),
    h: asNumber(yObj.get('h'), type === 'text' ? 40 : 150),
    text: asString(yObj.get('text'), ''),
    color: asString(yObj.get('color'), defaults.color),
    fill: asString(yObj.get('fill'), defaults.fill),
    stroke: asString(yObj.get('stroke'), defaults.stroke),
    strokeWidth: asNumber(yObj.get('strokeWidth'), type === 'sticky' ? 1 : 2),
    fontSize: asNumber(yObj.get('fontSize'), type === 'text' ? 18 : 15),
    zIndex: asNumber(yObj.get('zIndex'), type === 'frame' ? -100 : 0),
  };

  const fromId = yObj.get('fromId');
  const toId = yObj.get('toId');
  if (typeof fromId === 'string' && fromId) obj.fromId = fromId;
  if (typeof toId === 'string' && toId) obj.toId = toId;

  const fromX = yObj.get('fromX');
  const fromY = yObj.get('fromY');
  const toX = yObj.get('toX');
  const toY = yObj.get('toY');
  if (typeof fromX === 'number') obj.fromX = fromX;
  if (typeof fromY === 'number') obj.fromY = fromY;
  if (typeof toX === 'number') obj.toX = toX;
  if (typeof toY === 'number') obj.toY = toY;

  const locked = yObj.get('locked');
  if (typeof locked === 'boolean') obj.locked = locked;

  const rotation = yObj.get('rotation');
  if (typeof rotation === 'number') obj.rotation = rotation;

  const createdBy = yObj.get('createdBy');
  const updatedBy = yObj.get('updatedBy');
  if (typeof createdBy === 'string') obj.createdBy = createdBy;
  if (typeof updatedBy === 'string') obj.updatedBy = updatedBy;

  const createdAt = yObj.get('createdAt');
  const updatedAt = yObj.get('updatedAt');
  if (typeof createdAt === 'number') obj.createdAt = createdAt;
  if (typeof updatedAt === 'number') obj.updatedAt = updatedAt;

  const aiJobId = yObj.get('aiJobId');
  if (typeof aiJobId === 'string') obj.aiJobId = aiJobId;

  const meta = yObj.get('meta');
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    obj.meta = meta as Record<string, unknown>;
  }

  return obj;
}

export function getObject(doc: Y.Doc, id: string): BoardObject | null {
  const yObj = getObjectsMap(doc).get(id);
  if (!yObj) return null;
  return readYObject(id, yObj);
}

export function listObjects(doc: Y.Doc): BoardObject[] {
  const map = getObjectsMap(doc);
  const result: BoardObject[] = [];
  map.forEach((yObj, id) => {
    if (yObj instanceof Y.Map) {
      result.push(readYObject(id, yObj));
    }
  });
  result.sort((a, b) => {
    const za = a.zIndex ?? 0;
    const zb = b.zIndex ?? 0;
    if (za !== zb) return za - zb;
    const ca = a.createdAt ?? 0;
    const cb = b.createdAt ?? 0;
    if (ca !== cb) return ca - cb;
    return a.id.localeCompare(b.id);
  });
  return result;
}

export function toEvalObjectDTO(obj: BoardObject): EvalObjectDTO {
  const dto: EvalObjectDTO = {
    id: obj.id,
    type: obj.type,
    x: obj.x,
    y: obj.y,
    w: obj.w,
    h: obj.h,
    text: obj.text,
  };
  if (obj.color !== undefined) dto.color = obj.color;
  if (obj.fill !== undefined) dto.fill = obj.fill;
  if (obj.stroke !== undefined) dto.stroke = obj.stroke;
  if (obj.strokeWidth !== undefined) dto.strokeWidth = obj.strokeWidth;
  if (obj.fontSize !== undefined) dto.fontSize = obj.fontSize;
  if (obj.zIndex !== undefined) dto.zIndex = obj.zIndex;
  if (obj.fromId !== undefined) dto.fromId = obj.fromId;
  if (obj.toId !== undefined) dto.toId = obj.toId;
  if (obj.fromX !== undefined) dto.fromX = obj.fromX;
  if (obj.fromY !== undefined) dto.fromY = obj.fromY;
  if (obj.toX !== undefined) dto.toX = obj.toX;
  if (obj.toY !== undefined) dto.toY = obj.toY;
  if (obj.updatedBy !== undefined) dto.updatedBy = obj.updatedBy;
  if (obj.updatedAt !== undefined) dto.updatedAt = obj.updatedAt;
  return dto;
}

function writeObjectFields(yObj: Y.Map<unknown>, fields: Partial<BoardObject>): void {
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    yObj.set(key, value);
  }
}

export function upsertObjectInDoc(
  doc: Y.Doc,
  obj: BoardObject,
  origin: unknown = 'local',
): BoardObject {
  const now = Date.now();
  const defaults = DEFAULT_COLORS[obj.type];
  const full: BoardObject = {
    ...obj,
    color: obj.color ?? defaults.color,
    fill: obj.fill ?? defaults.fill,
    stroke: obj.stroke ?? defaults.stroke,
    strokeWidth: obj.strokeWidth ?? (obj.type === 'sticky' ? 1 : 2),
    fontSize: obj.fontSize ?? (obj.type === 'text' ? 18 : 15),
    zIndex: obj.zIndex ?? (obj.type === 'frame' ? -100 : 0),
    createdAt: obj.createdAt ?? now,
    updatedAt: obj.updatedAt ?? now,
  };

  doc.transact(() => {
    const map = getObjectsMap(doc);
    let yObj = map.get(full.id);
    if (!(yObj instanceof Y.Map)) {
      yObj = new Y.Map<unknown>();
      map.set(full.id, yObj);
    }
    writeObjectFields(yObj, full);
  }, origin);

  return full;
}

export function patchObjectInDoc(
  doc: Y.Doc,
  id: string,
  patch: Partial<BoardObject>,
  origin: unknown = 'local',
): BoardObject | null {
  let updated: BoardObject | null = null;
  doc.transact(() => {
    const map = getObjectsMap(doc);
    const yObj = map.get(id);
    if (!(yObj instanceof Y.Map)) return;
    writeObjectFields(yObj, { ...patch, id, updatedAt: Date.now() });
    updated = readYObject(id, yObj);
  }, origin);
  return updated;
}

export function deleteObjectsInDoc(
  doc: Y.Doc,
  ids: string[],
  origin: unknown = 'local',
): number {
  let count = 0;
  doc.transact(() => {
    const map = getObjectsMap(doc);
    for (const id of ids) {
      if (map.has(id)) {
        map.delete(id);
        count++;
      }
    }
  }, origin);
  return count;
}

export function replaceAllObjectsInDoc(
  doc: Y.Doc,
  objects: BoardObject[],
  origin: unknown = 'restore',
): void {
  const incoming = new Set(objects.map((o) => o.id));
  doc.transact(() => {
    const map = getObjectsMap(doc);
    // Delete objects absent from restored snapshot
    const toDelete: string[] = [];
    map.forEach((_, key) => {
      if (!incoming.has(key)) toDelete.push(key);
    });
    for (const key of toDelete) {
      map.delete(key);
    }
    // Upsert objects from snapshot, preserving Y.Map instances for clean field diffs
    for (const obj of objects) {
      let yObj = map.get(obj.id);
      if (!(yObj instanceof Y.Map)) {
        yObj = new Y.Map<unknown>();
        map.set(obj.id, yObj);
      }
      // Remove stale keys not on restored object
      const existingKeys = Array.from(yObj.keys());
      for (const k of existingKeys) {
        if (!(k in obj) || (obj as unknown as Record<string, unknown>)[k] === undefined) {
          yObj.delete(k);
        }
      }
      writeObjectFields(yObj, obj);
    }
  }, origin);
}

/**
 * Applies a batch of AI operations in a single atomic CRDT transaction
 * tagged with the initiating user's origin, returning an exact inverse
 * payload so the user can undo the AI operation even across restarts.
 */
export function applyAiOperations(
  doc: Y.Doc,
  jobId: string,
  operations: AIOperation[],
  origin: unknown,
  actorUserId?: string,
): AIOperationInverse {
  const inverse: AIOperationInverse = {
    jobId,
    createdIds: [],
    previousObjects: [],
    deletedObjects: [],
  };

  const now = Date.now();
  const seenPrev = new Set<string>();

  doc.transact(() => {
    const map = getObjectsMap(doc);
    for (const op of operations) {
      if (op.kind === 'create' && op.object) {
        const exists = map.get(op.id);
        if (exists instanceof Y.Map) {
          if (!seenPrev.has(op.id)) {
            inverse.previousObjects.push({ id: op.id, snapshot: readYObject(op.id, exists) });
            seenPrev.add(op.id);
          }
        } else {
          inverse.createdIds.push(op.id);
        }
        const defaults = DEFAULT_COLORS[op.object.type];
        const yObj = exists instanceof Y.Map ? exists : new Y.Map<unknown>();
        if (!(exists instanceof Y.Map)) map.set(op.id, yObj);
        writeObjectFields(yObj, {
          ...op.object,
          id: op.id,
          color: op.object.color ?? defaults.color,
          fill: op.object.fill ?? defaults.fill,
          stroke: op.object.stroke ?? defaults.stroke,
          strokeWidth: op.object.strokeWidth ?? (op.object.type === 'sticky' ? 1 : 2),
          fontSize: op.object.fontSize ?? (op.object.type === 'text' ? 18 : 15),
          zIndex: op.object.zIndex ?? (op.object.type === 'frame' ? -100 : 0),
          createdBy: actorUserId ?? op.object.createdBy,
          updatedBy: actorUserId ?? op.object.updatedBy,
          createdAt: op.object.createdAt ?? now,
          updatedAt: now,
          aiJobId: jobId,
        });
      } else if (op.kind === 'patch' && op.patch) {
        const existing = map.get(op.id);
        if (existing instanceof Y.Map) {
          if (!seenPrev.has(op.id)) {
            inverse.previousObjects.push({ id: op.id, snapshot: readYObject(op.id, existing) });
            seenPrev.add(op.id);
          }
          writeObjectFields(existing, {
            ...op.patch,
            id: op.id,
            updatedBy: actorUserId ?? op.patch.updatedBy,
            updatedAt: now,
            aiJobId: jobId,
          });
        }
      } else if (op.kind === 'delete') {
        const existing = map.get(op.id);
        if (existing instanceof Y.Map) {
          inverse.deletedObjects.push(readYObject(op.id, existing));
          map.delete(op.id);
        }
      }
    }
  }, origin);

  return inverse;
}

export function revertAiOperations(
  doc: Y.Doc,
  inverse: AIOperationInverse,
  origin: unknown,
): void {
  doc.transact(() => {
    const map = getObjectsMap(doc);
    for (const id of inverse.createdIds) {
      map.delete(id);
    }
    for (const prev of inverse.previousObjects) {
      let yObj = map.get(prev.id);
      if (!(yObj instanceof Y.Map)) {
        yObj = new Y.Map<unknown>();
        map.set(prev.id, yObj);
      }
      const existingKeys = Array.from(yObj.keys());
      for (const k of existingKeys) {
        if (!(k in prev.snapshot) || (prev.snapshot as unknown as Record<string, unknown>)[k] === undefined) {
          yObj.delete(k);
        }
      }
      writeObjectFields(yObj, prev.snapshot);
    }
    for (const deleted of inverse.deletedObjects) {
      const yObj = new Y.Map<unknown>();
      writeObjectFields(yObj, deleted);
      map.set(deleted.id, yObj);
    }
  }, origin);
}

export function createUserUndoManager(doc: Y.Doc, userOrigin: string): Y.UndoManager {
  return new Y.UndoManager(getObjectsMap(doc), {
    trackedOrigins: new Set([userOrigin]),
    captureTimeout: 400,
  });
}

export function computeBounds(objects: BoardObject[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
} {
  if (objects.length === 0) {
    return { minX: 0, minY: 0, maxX: 800, maxY: 600, width: 800, height: 600 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const o of objects) {
    const ox = o.type === 'connector' ? Math.min(o.fromX ?? o.x, o.toX ?? o.x + o.w) : o.x;
    const oy = o.type === 'connector' ? Math.min(o.fromY ?? o.y, o.toY ?? o.y + o.h) : o.y;
    const ex = o.type === 'connector' ? Math.max(o.fromX ?? o.x, o.toX ?? o.x + o.w) : o.x + o.w;
    const ey = o.type === 'connector' ? Math.max(o.fromY ?? o.y, o.toY ?? o.y + o.h) : o.y + o.h;
    if (ox < minX) minX = ox;
    if (oy < minY) minY = oy;
    if (ex > maxX) maxX = ex;
    if (ey > maxY) maxY = ey;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(100, maxX - minX),
    height: Math.max(100, maxY - minY),
  };
}
