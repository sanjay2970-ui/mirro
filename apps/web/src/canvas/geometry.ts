import type { BoardObject } from '@mirro/shared';

export interface Camera {
  x: number; // world X at top-left
  y: number; // world Y at top-left
  zoom: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export function screenToWorld(sx: number, sy: number, cam: Camera): { x: number; y: number } {
  return { x: sx / cam.zoom + cam.x, y: sy / cam.zoom + cam.y };
}

export function worldToScreen(wx: number, wy: number, cam: Camera): { x: number; y: number } {
  return { x: (wx - cam.x) * cam.zoom, y: (wy - cam.y) * cam.zoom };
}

export function resolveConnectorEndpoints(
  conn: BoardObject,
  byId: Map<string, BoardObject>,
): { x1: number; y1: number; x2: number; y2: number } {
  const from = conn.fromId ? byId.get(conn.fromId) : undefined;
  const to = conn.toId ? byId.get(conn.toId) : undefined;

  let x1 = conn.fromX ?? conn.x;
  let y1 = conn.fromY ?? conn.y;
  let x2 = conn.toX ?? conn.x + conn.w;
  let y2 = conn.toY ?? conn.y + conn.h;

  if (from && to) {
    const fc = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
    const tc = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
    const dx = tc.x - fc.x;
    const dy = tc.y - fc.y;
    if (Math.abs(dx) >= Math.abs(dy)) {
      x1 = dx >= 0 ? from.x + from.w : from.x;
      y1 = fc.y;
      x2 = dx >= 0 ? to.x : to.x + to.w;
      y2 = tc.y;
    } else {
      x1 = fc.x;
      y1 = dy >= 0 ? from.y + from.h : from.y;
      x2 = tc.x;
      y2 = dy >= 0 ? to.y : to.y + to.h;
    }
  } else if (from) {
    x1 = from.x + from.w / 2;
    y1 = from.y + from.h / 2;
  } else if (to) {
    x2 = to.x + to.w / 2;
    y2 = to.y + to.h / 2;
  }

  return { x1, y1, x2, y2 };
}

export function getObjectBox(obj: BoardObject, byId: Map<string, BoardObject>): Rect {
  if (obj.type === 'connector') {
    const { x1, y1, x2, y2 } = resolveConnectorEndpoints(obj, byId);
    const minX = Math.min(x1, x2);
    const minY = Math.min(y1, y2);
    return { x: minX, y: minY, w: Math.max(8, Math.abs(x2 - x1)), h: Math.max(8, Math.abs(y2 - y1)) };
  }
  return { x: obj.x, y: obj.y, w: obj.w, h: obj.h };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

export function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestObject(
  wx: number,
  wy: number,
  obj: BoardObject,
  byId: Map<string, BoardObject>,
  tolerance = 8,
): boolean {
  if (obj.type === 'connector') {
    const { x1, y1, x2, y2 } = resolveConnectorEndpoints(obj, byId);
    return pointToSegmentDistance(wx, wy, x1, y1, x2, y2) <= tolerance;
  }
  if (obj.type === 'ellipse') {
    const rx = Math.max(1, obj.w / 2);
    const ry = Math.max(1, obj.h / 2);
    const cx = obj.x + rx;
    const cy = obj.y + ry;
    const nx = (wx - cx) / rx;
    const ny = (wy - cy) / ry;
    return nx * nx + ny * ny <= 1.05;
  }
  return wx >= obj.x && wx <= obj.x + obj.w && wy >= obj.y && wy <= obj.y + obj.h;
}

export function getResizeHandles(obj: BoardObject): Array<{ id: HandleId; x: number; y: number }> {
  const { x, y, w, h } = obj;
  return [
    { id: 'nw', x, y },
    { id: 'n', x: x + w / 2, y },
    { id: 'ne', x: x + w, y },
    { id: 'e', x: x + w, y: y + h / 2 },
    { id: 'se', x: x + w, y: y + h },
    { id: 's', x: x + w / 2, y: y + h },
    { id: 'sw', x, y: y + h },
    { id: 'w', x, y: y + h / 2 },
  ];
}

export function applyResize(
  orig: Rect,
  handle: HandleId,
  dx: number,
  dy: number,
  minSize = 36,
): Rect {
  let { x, y, w, h } = orig;
  if (handle.includes('e')) w = Math.max(minSize, orig.w + dx);
  if (handle.includes('s')) h = Math.max(minSize, orig.h + dy);
  if (handle.includes('w')) {
    const nw = Math.max(minSize, orig.w - dx);
    x = orig.x + (orig.w - nw);
    w = nw;
  }
  if (handle.includes('n')) {
    const nh = Math.max(minSize, orig.h - dy);
    y = orig.y + (orig.h - nh);
    h = nh;
  }
  return { x, y, w, h };
}
