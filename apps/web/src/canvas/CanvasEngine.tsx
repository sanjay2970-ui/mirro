import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { canEdit, computeBounds, DEFAULT_COLORS, type BoardObject, type ObjectType } from '@mirro/shared';
import type { BoardSessionController } from '../store/boardSession';
import {
  applyResize,
  getObjectBox,
  getResizeHandles,
  hitTestObject,
  rectsIntersect,
  resolveConnectorEndpoints,
  screenToWorld,
  type Camera,
  type HandleId,
  type Rect,
} from './geometry';

export type ToolMode = 'select' | 'hand' | ObjectType;

export interface CanvasEngineHandle {
  fitToContent: () => void;
  zoomBy: (factor: number) => void;
  resetZoom: () => void;
  getCameraCenter: () => { x: number; y: number };
}

interface CanvasEngineProps {
  session: BoardSessionController;
  tool: ToolMode;
  onToolChange: (tool: ToolMode) => void;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  commentCounts: Map<string, number>;
  onOpenCommentsForObject: (objectId: string) => void;
  onZoomChange?: (zoom: number) => void;
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!text) return [];
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    const words = para.split(' ');
    let current = words[0] ?? '';
    for (let i = 1; i < words.length; i++) {
      const test = current + ' ' + words[i];
      if (ctx.measureText(test).width <= maxWidth) {
        current = test;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export const CanvasEngine = React.forwardRef<CanvasEngineHandle, CanvasEngineProps>(
  function CanvasEngine(
    {
      session,
      tool,
      onToolChange,
      selectedIds,
      onSelectionChange,
      commentCounts,
      onOpenCommentsForObject,
      onZoomChange,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const cameraRef = useRef<Camera>({ x: -120, y: -80, zoom: 1 });
    const dirtyRef = useRef(true);
    const selectedSetRef = useRef<Set<string>>(new Set(selectedIds));
    const spaceDownRef = useRef(false);
    const toolRef = useRef<ToolMode>(tool);
    const commentCountsRef = useRef(commentCounts);

    // Inline text editor state (only mounted when double-clicking an object)
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editingText, setEditingText] = useState('');
    const [editorRect, setEditorRect] = useState<{
      left: number;
      top: number;
      width: number;
      height: number;
      fontSize: number;
      color: string;
      bg: string;
    } | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    // Drag interaction state kept purely in ref (zero React re-renders while dragging!)
    const dragRef = useRef<
      | null
      | { kind: 'pan'; startSX: number; startSY: number; origCX: number; origCY: number }
      | { kind: 'move'; startWX: number; startWY: number; origins: Array<{ id: string; x: number; y: number }> }
      | { kind: 'resize'; id: string; handle: HandleId; startWX: number; startWY: number; orig: Rect }
      | { kind: 'marquee'; startWX: number; startWY: number; currWX: number; currWY: number }
      | { kind: 'connector'; fromId: string; fromX: number; fromY: number; currWX: number; currWY: number }
    >(null);

    useEffect(() => {
      selectedSetRef.current = new Set(selectedIds);
      dirtyRef.current = true;
    }, [selectedIds]);

    useEffect(() => {
      toolRef.current = tool;
    }, [tool]);

    useEffect(() => {
      commentCountsRef.current = commentCounts;
      dirtyRef.current = true;
    }, [commentCounts]);

    const fitToContent = () => {
      const container = containerRef.current;
      if (!container) return;
      const objects = session.getObjects();
      const bounds = computeBounds(objects);
      const cw = container.clientWidth || 1000;
      const ch = container.clientHeight || 700;
      const pad = 100;
      const zoom = Math.max(
        0.1,
        Math.min(2.0, Math.min((cw - pad * 2) / bounds.width, (ch - pad * 2) / bounds.height)),
      );
      cameraRef.current = {
        x: bounds.minX - (cw / zoom - bounds.width) / 2,
        y: bounds.minY - (ch / zoom - bounds.height) / 2,
        zoom,
      };
      onZoomChange?.(zoom);
      dirtyRef.current = true;
    };

    const zoomAtPoint = (sx: number, sy: number, factor: number) => {
      const cam = cameraRef.current;
      const before = screenToWorld(sx, sy, cam);
      const nextZoom = Math.max(0.08, Math.min(4, cam.zoom * factor));
      cameraRef.current = {
        zoom: nextZoom,
        x: before.x - sx / nextZoom,
        y: before.y - sy / nextZoom,
      };
      onZoomChange?.(nextZoom);
      dirtyRef.current = true;
    };

    useImperativeHandle(ref, () => ({
      fitToContent,
      zoomBy: (factor: number) => {
        const c = containerRef.current;
        zoomAtPoint((c?.clientWidth ?? 800) / 2, (c?.clientHeight ?? 600) / 2, factor);
      },
      resetZoom: () => {
        const c = containerRef.current;
        const cam = cameraRef.current;
        const cx = cam.x + (c?.clientWidth ?? 800) / 2 / cam.zoom;
        const cy = cam.y + (c?.clientHeight ?? 600) / 2 / cam.zoom;
        cameraRef.current = {
          zoom: 1,
          x: cx - (c?.clientWidth ?? 800) / 2,
          y: cy - (c?.clientHeight ?? 600) / 2,
        };
        onZoomChange?.(1);
        dirtyRef.current = true;
      },
      getCameraCenter: () => {
        const c = containerRef.current;
        const cam = cameraRef.current;
        return {
          x: cam.x + (c?.clientWidth ?? 800) / 2 / cam.zoom,
          y: cam.y + (c?.clientHeight ?? 600) / 2 / cam.zoom,
        };
      },
    }));

    // Auto-fit once initial CRDT sync completes
    useEffect(() => {
      let didFit = false;
      return session.onState(() => {
        if (!didFit && session.hasSyncedOnce) {
          didFit = true;
          if (session.getObjects().length > 0) fitToContent();
        }
      });
    }, [session]);

    // Subscribe to CRDT & presence updates
    useEffect(() => {
      const unsubCanvas = session.onCanvas(() => {
        dirtyRef.current = true;
      });
      const unsubPresence = session.onPresence(() => {
        dirtyRef.current = true;
      });
      return () => {
        unsubCanvas();
        unsubPresence();
      };
    }, [session]);

    // Main RAF canvas render loop with viewport culling
    useEffect(() => {
      let rafId = 0;

      const render = () => {
        rafId = requestAnimationFrame(render);
        if (!dirtyRef.current) return;
        dirtyRef.current = false;

        const container = containerRef.current;
        const canvas = canvasRef.current;
        if (!container || !canvas) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const width = container.clientWidth;
        const height = container.clientHeight;
        if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
          canvas.width = Math.round(width * dpr);
          canvas.height = Math.round(height * dpr);
          canvas.style.width = `${width}px`;
          canvas.style.height = `${height}px`;
        }

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const cam = cameraRef.current;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // Background
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(0, 0, width, height);

        // Subtle infinite dot grid
        const baseStep = cam.zoom < 0.25 ? 160 : cam.zoom < 0.5 ? 80 : 32;
        const screenStep = baseStep * cam.zoom;
        if (screenStep >= 10) {
          const offsetX = ((-cam.x * cam.zoom) % screenStep + screenStep) % screenStep;
          const offsetY = ((-cam.y * cam.zoom) % screenStep + screenStep) % screenStep;
          ctx.fillStyle = cam.zoom < 0.5 ? '#CBD5E1' : '#D4DCE7';
          const radius = cam.zoom < 0.5 ? 1.1 : 1.3;
          ctx.beginPath();
          for (let gx = offsetX; gx < width; gx += screenStep) {
            for (let gy = offsetY; gy < height; gy += screenStep) {
              ctx.moveTo(gx + radius, gy);
              ctx.arc(gx, gy, radius, 0, Math.PI * 2);
            }
          }
          ctx.fill();
        }

        // Transform into world space
        ctx.save();
        ctx.scale(cam.zoom, cam.zoom);
        ctx.translate(-cam.x, -cam.y);

        // Compute visible world rectangle for viewport culling (+ margin)
        const margin = 60 / cam.zoom;
        const viewRect: Rect = {
          x: cam.x - margin,
          y: cam.y - margin,
          w: width / cam.zoom + margin * 2,
          h: height / cam.zoom + margin * 2,
        };

        const objects = session.getObjects();
        const byId = session.getObjectMap();
        const selected = selectedSetRef.current;
        const showText = cam.zoom >= 0.22;
        const showShadows = cam.zoom >= 0.35 && objects.length < 1500;
        const counts = commentCountsRef.current;

        for (let i = 0; i < objects.length; i++) {
          const obj = objects[i];
          const box = getObjectBox(obj, byId);
          if (!rectsIntersect(box, viewRect)) continue;

          const isSelected = selected.has(obj.id);

          if (obj.type === 'connector') {
            const { x1, y1, x2, y2 } = resolveConnectorEndpoints(obj, byId);
            const stroke = isSelected ? '#4F46E5' : obj.stroke ?? '#475569';
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.strokeStyle = stroke;
            ctx.lineWidth = (obj.strokeWidth ?? 2) + (isSelected ? 1 : 0);
            ctx.stroke();

            // Arrowhead
            const angle = Math.atan2(y2 - y1, x2 - x1);
            const ah = 10;
            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - ah * Math.cos(angle - 0.38), y2 - ah * Math.sin(angle - 0.38));
            ctx.lineTo(x2 - ah * Math.cos(angle + 0.38), y2 - ah * Math.sin(angle + 0.38));
            ctx.closePath();
            ctx.fillStyle = stroke;
            ctx.fill();

            if (showText && obj.text) {
              const mx = (x1 + x2) / 2;
              const my = (y1 + y2) / 2;
              ctx.font = '500 12px Inter, sans-serif';
              const tw = ctx.measureText(obj.text).width;
              ctx.fillStyle = 'rgba(255,255,255,0.92)';
              drawRoundedRect(ctx, mx - tw / 2 - 6, my - 10, tw + 12, 20, 4);
              ctx.fill();
              ctx.fillStyle = '#334155';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(obj.text, mx, my);
            }
            continue;
          }

          if (showShadows && obj.type === 'sticky') {
            ctx.shadowColor = 'rgba(15, 23, 42, 0.12)';
            ctx.shadowBlur = 14;
            ctx.shadowOffsetY = 5;
          } else if (showShadows && (obj.type === 'rect' || obj.type === 'ellipse')) {
            ctx.shadowColor = 'rgba(15, 23, 42, 0.06)';
            ctx.shadowBlur = 8;
            ctx.shadowOffsetY = 2;
          }

          if (obj.type === 'frame') {
            ctx.fillStyle = obj.fill ?? '#F8FAFC';
            ctx.globalAlpha = 0.72;
            drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 14);
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.strokeStyle = isSelected ? '#4F46E5' : obj.stroke ?? '#94A3B8';
            ctx.lineWidth = isSelected ? 2.5 / cam.zoom : 1.5;
            ctx.setLineDash([8, 6]);
            ctx.stroke();
            ctx.setLineDash([]);

            if (showText && obj.text) {
              ctx.fillStyle = obj.color ?? '#334155';
              ctx.font = '600 15px Inter, sans-serif';
              ctx.textAlign = 'left';
              ctx.textBaseline = 'top';
              ctx.fillText(obj.text, obj.x + 16, obj.y + 14, obj.w - 32);
            }
          } else if (obj.type === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(
              obj.x + obj.w / 2,
              obj.y + obj.h / 2,
              Math.max(1, obj.w / 2),
              Math.max(1, obj.h / 2),
              0,
              0,
              Math.PI * 2,
            );
            ctx.fillStyle = obj.fill ?? '#EEF2FF';
            ctx.fill();
            ctx.shadowColor = 'transparent';
            ctx.strokeStyle = isSelected ? '#4F46E5' : obj.stroke ?? '#6366F1';
            ctx.lineWidth = isSelected ? 2.5 : obj.strokeWidth ?? 2;
            ctx.stroke();
          } else if (obj.type === 'sticky') {
            drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 6);
            ctx.fillStyle = obj.fill ?? '#FEF08A';
            ctx.fill();
            ctx.shadowColor = 'transparent';
            ctx.strokeStyle = isSelected ? '#4F46E5' : obj.stroke ?? '#EAB308';
            ctx.lineWidth = isSelected ? 2.5 : 1;
            ctx.stroke();
            // subtle folded corner accent
            ctx.fillStyle = 'rgba(0,0,0,0.06)';
            ctx.beginPath();
            ctx.moveTo(obj.x + obj.w - 14, obj.y + obj.h);
            ctx.lineTo(obj.x + obj.w, obj.y + obj.h - 14);
            ctx.lineTo(obj.x + obj.w, obj.y + obj.h);
            ctx.closePath();
            ctx.fill();
          } else if (obj.type === 'rect') {
            drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 10);
            ctx.fillStyle = obj.fill ?? '#FFFFFF';
            ctx.fill();
            ctx.shadowColor = 'transparent';
            ctx.strokeStyle = isSelected ? '#4F46E5' : obj.stroke ?? '#4F46E5';
            ctx.lineWidth = isSelected ? 2.5 : obj.strokeWidth ?? 2;
            ctx.stroke();
          }

          ctx.shadowColor = 'transparent';
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;

          // Text content
          if (showText && obj.type !== 'frame' && obj.text && editingId !== obj.id) {
            const fs = obj.fontSize ?? (obj.type === 'text' ? 18 : 14);
            ctx.font = `${obj.type === 'text' ? '500 ' : ''}${fs}px Inter, sans-serif`;
            ctx.fillStyle = obj.color ?? '#0F172A';
            const pad = obj.type === 'text' ? 4 : 14;
            const maxW = Math.max(20, obj.w - pad * 2);
            const lines = wrapTextLines(ctx, obj.text, maxW);
            const lineH = fs * 1.32;
            const totalH = lines.length * lineH;
            ctx.textAlign = obj.type === 'text' || obj.type === 'sticky' ? 'left' : 'center';
            ctx.textBaseline = 'top';
            const tx = obj.type === 'text' || obj.type === 'sticky' ? obj.x + pad : obj.x + obj.w / 2;
            const startY =
              obj.type === 'text'
                ? obj.y + 4
                : obj.y + Math.max(pad, (obj.h - totalH) / 2);

            ctx.save();
            ctx.beginPath();
            ctx.rect(obj.x + 2, obj.y + 2, obj.w - 4, obj.h - 4);
            ctx.clip();
            for (let li = 0; li < lines.length; li++) {
              ctx.fillText(lines[li], tx, startY + li * lineH);
            }
            ctx.restore();
          }

          // Comment indicator badge
          const cCount = counts.get(obj.id) ?? 0;
          if (cCount > 0 && cam.zoom >= 0.35) {
            const bx = obj.x + obj.w - 8;
            const by = obj.y - 8;
            ctx.beginPath();
            ctx.arc(bx, by, 11, 0, Math.PI * 2);
            ctx.fillStyle = '#4F46E5';
            ctx.fill();
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.fillStyle = '#FFFFFF';
            ctx.font = '700 10px Inter, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(cCount), bx, by + 0.5);
          }

          // Selection outline & resize handles
          if (isSelected) {
            ctx.strokeStyle = '#4F46E5';
            ctx.lineWidth = 1.75 / cam.zoom;
            ctx.strokeRect(obj.x - 1, obj.y - 1, obj.w + 2, obj.h + 2);
            if (selected.size === 1 && canEdit(session.role)) {
              const hs = 8 / cam.zoom;
              for (const h of getResizeHandles(obj)) {
                ctx.fillStyle = '#FFFFFF';
                ctx.strokeStyle = '#4F46E5';
                ctx.lineWidth = 1.75 / cam.zoom;
                ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
                ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
              }
            }
          }
        }

        // Active connector preview
        const drag = dragRef.current;
        if (drag?.kind === 'connector') {
          ctx.beginPath();
          ctx.moveTo(drag.fromX, drag.fromY);
          ctx.lineTo(drag.currWX, drag.currWY);
          ctx.strokeStyle = '#4F46E5';
          ctx.lineWidth = 2 / cam.zoom;
          ctx.setLineDash([6 / cam.zoom, 4 / cam.zoom]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Active marquee selection box
        if (drag?.kind === 'marquee') {
          const rx = Math.min(drag.startWX, drag.currWX);
          const ry = Math.min(drag.startWY, drag.currWY);
          const rw = Math.abs(drag.currWX - drag.startWX);
          const rh = Math.abs(drag.currWY - drag.startWY);
          ctx.fillStyle = 'rgba(79, 70, 229, 0.08)';
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeStyle = '#4F46E5';
          ctx.lineWidth = 1.25 / cam.zoom;
          ctx.strokeRect(rx, ry, rw, rh);
        }

        ctx.restore();

        // Draw remote live named cursors in screen space for crisp sizing at any zoom
        const now = Date.now();
        for (const cursor of session.cursors.values()) {
          if (now - cursor.lastSeen > 30000) continue;
          const sx = (cursor.x - cam.x) * cam.zoom;
          const sy = (cursor.y - cam.y) * cam.zoom;
          if (sx < -60 || sy < -60 || sx > width + 60 || sy > height + 60) continue;

          ctx.save();
          ctx.translate(sx, sy);
          // Crisp cursor arrow
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(0, 16);
          ctx.lineTo(4.5, 12.5);
          ctx.lineTo(10.5, 13.5);
          ctx.closePath();
          ctx.fillStyle = cursor.color;
          ctx.fill();
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          // Name pill
          ctx.font = '600 11px Inter, sans-serif';
          const label = cursor.name;
          const tw = ctx.measureText(label).width;
          drawRoundedRect(ctx, 11, 14, tw + 12, 20, 6);
          ctx.fillStyle = cursor.color;
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, 17, 24);
          ctx.restore();
        }
      };

      rafId = requestAnimationFrame(render);
      return () => cancelAnimationFrame(rafId);
    }, [session, editingId]);

    // Resize observer to keep canvas crisp on window/drawer resize
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      const ro = new ResizeObserver(() => {
        dirtyRef.current = true;
      });
      ro.observe(container);
      return () => ro.disconnect();
    }, []);

    // Keyboard shortcuts
    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable;
        if (e.code === 'Space' && !isTyping) {
          spaceDownRef.current = true;
        }
        if (isTyping) return;

        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) session.redo();
          else void session.undo();
          return;
        }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
          e.preventDefault();
          session.redo();
          return;
        }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          onSelectionChange(session.getObjects().map((o) => o.id));
          return;
        }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
          e.preventDefault();
          if (!canEdit(session.role)) return;
          const byId = session.getObjectMap();
          const newIds: string[] = [];
          for (const id of selectedSetRef.current) {
            const orig = byId.get(id);
            if (!orig) continue;
            const nid = `obj_${Math.random().toString(36).slice(2, 10)}`;
            session.createObject({ ...orig, id: nid, x: orig.x + 28, y: orig.y + 28 });
            newIds.push(nid);
          }
          if (newIds.length > 0) onSelectionChange(newIds);
          return;
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && selectedSetRef.current.size > 0) {
          e.preventDefault();
          if (!canEdit(session.role)) return;
          session.deleteObjects(Array.from(selectedSetRef.current));
          onSelectionChange([]);
          return;
        }
        if (e.key === 'Escape') {
          onToolChange('select');
          onSelectionChange([]);
          return;
        }
        const k = e.key.toLowerCase();
        if (k === 'v') onToolChange('select');
        else if (k === 'h') onToolChange('hand');
        else if (k === 's' || k === 'n') onToolChange('sticky');
        else if (k === 'r') onToolChange('rect');
        else if (k === 'e' || k === 'o') onToolChange('ellipse');
        else if (k === 't') onToolChange('text');
        else if (k === 'c' || k === 'l') onToolChange('connector');
        else if (k === 'f') {
          if (e.shiftKey) fitToContent();
          else onToolChange('frame');
        } else if (k === '=' || k === '+') {
          const c = containerRef.current;
          zoomAtPoint((c?.clientWidth ?? 800) / 2, (c?.clientHeight ?? 600) / 2, 1.2);
        } else if (k === '-') {
          const c = containerRef.current;
          zoomAtPoint((c?.clientWidth ?? 800) / 2, (c?.clientHeight ?? 600) / 2, 1 / 1.2);
        }
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') spaceDownRef.current = false;
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
      };
    }, [session, onToolChange, onSelectionChange]);

    // Wheel zoom / trackpad pan
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (e.ctrlKey || e.metaKey) {
          const factor = Math.exp(-e.deltaY * 0.008);
          zoomAtPoint(sx, sy, factor);
        } else {
          // Smooth wheel zoom if large discrete steps, pan otherwise
          const cam = cameraRef.current;
          cameraRef.current = {
            ...cam,
            x: cam.x + e.deltaX / cam.zoom,
            y: cam.y + e.deltaY / cam.zoom,
          };
          dirtyRef.current = true;
        }
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, []);

    const getPointerCoords = (e: React.PointerEvent) => {
      const rect = containerRef.current!.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const world = screenToWorld(sx, sy, cameraRef.current);
      return { sx, sy, wx: world.x, wy: world.y };
    };

    const pickTopObject = (wx: number, wy: number): BoardObject | null => {
      const objects = session.getObjects();
      const byId = session.getObjectMap();
      const tol = 10 / cameraRef.current.zoom;
      for (let i = objects.length - 1; i >= 0; i--) {
        if (hitTestObject(wx, wy, objects[i], byId, tol)) return objects[i];
      }
      return null;
    };

    const openInlineEditor = (obj: BoardObject) => {
      if (!canEdit(session.role) || obj.type === 'connector') return;
      const cam = cameraRef.current;
      setEditingId(obj.id);
      setEditingText(obj.text);
      setEditorRect({
        left: (obj.x - cam.x) * cam.zoom,
        top: (obj.y - cam.y) * cam.zoom,
        width: Math.max(120, obj.w * cam.zoom),
        height: Math.max(48, obj.h * cam.zoom),
        fontSize: Math.max(12, (obj.fontSize ?? 14) * cam.zoom),
        color: obj.color ?? '#0F172A',
        bg: obj.type === 'text' ? 'rgba(255,255,255,0.92)' : obj.fill ?? '#FFFFFF',
      });
      dirtyRef.current = true;
      setTimeout(() => {
        textareaRef.current?.focus();
        textareaRef.current?.select();
      }, 10);
    };

    const commitInlineEditor = () => {
      if (editingId) {
        session.patchObject(editingId, { text: editingText });
      }
      setEditingId(null);
      setEditorRect(null);
      dirtyRef.current = true;
    };

    const onPointerDown = (e: React.PointerEvent) => {
      if (editingId) commitInlineEditor();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      const { sx, sy, wx, wy } = getPointerCoords(e);
      const cam = cameraRef.current;
      const activeTool = spaceDownRef.current || e.button === 1 ? 'hand' : toolRef.current;

      if (activeTool === 'hand') {
        dragRef.current = { kind: 'pan', startSX: sx, startSY: sy, origCX: cam.x, origCY: cam.y };
        return;
      }

      // Check comment badge click first
      const objects = session.getObjects();
      for (let i = objects.length - 1; i >= 0; i--) {
        const obj = objects[i];
        if ((commentCountsRef.current.get(obj.id) ?? 0) > 0) {
          const dist = Math.hypot(wx - (obj.x + obj.w - 8), wy - (obj.y - 8));
          if (dist <= 13 / cam.zoom) {
            onOpenCommentsForObject(obj.id);
            return;
          }
        }
      }

      // Creating a new shape
      if (activeTool !== 'select' && activeTool !== 'connector') {
        if (!canEdit(session.role)) return;
        const sizeMap: Record<string, { w: number; h: number; text: string }> = {
          sticky: { w: 220, h: 150, text: 'New note' },
          rect: { w: 200, h: 100, text: 'Component' },
          ellipse: { w: 180, h: 110, text: 'Service' },
          text: { w: 220, h: 48, text: 'Heading text' },
          frame: { w: 420, h: 300, text: 'Frame' },
        };
        const spec = sizeMap[activeTool] ?? { w: 200, h: 140, text: '' };
        const defaults = DEFAULT_COLORS[activeTool];
        const id = `obj_${Math.random().toString(36).slice(2, 10)}`;
        const created = session.createObject({
          id,
          type: activeTool,
          x: wx - spec.w / 2,
          y: wy - spec.h / 2,
          w: spec.w,
          h: spec.h,
          text: spec.text,
          fill: defaults.fill,
          stroke: defaults.stroke,
          color: defaults.color,
          zIndex: activeTool === 'frame' ? -100 : 10,
        });
        onSelectionChange([id]);
        onToolChange('select');
        openInlineEditor(created);
        return;
      }

      // Creating a connector
      if (activeTool === 'connector') {
        if (!canEdit(session.role)) return;
        const hit = pickTopObject(wx, wy);
        if (hit && hit.type !== 'connector') {
          dragRef.current = {
            kind: 'connector',
            fromId: hit.id,
            fromX: hit.x + hit.w / 2,
            fromY: hit.y + hit.h / 2,
            currWX: wx,
            currWY: wy,
          };
        }
        return;
      }

      // Select mode: check resize handles on single selection
      if (selectedSetRef.current.size === 1 && canEdit(session.role)) {
        const sid = Array.from(selectedSetRef.current)[0];
        const sobj = session.getObjectMap().get(sid);
        if (sobj && sobj.type !== 'connector') {
          for (const h of getResizeHandles(sobj)) {
            if (Math.hypot(wx - h.x, wy - h.y) <= 10 / cam.zoom) {
              dragRef.current = {
                kind: 'resize',
                id: sid,
                handle: h.id,
                startWX: wx,
                startWY: wy,
                orig: { x: sobj.x, y: sobj.y, w: sobj.w, h: sobj.h },
              };
              return;
            }
          }
        }
      }

      const hit = pickTopObject(wx, wy);
      if (hit) {
        let nextSel = new Set(selectedSetRef.current);
        if (e.shiftKey) {
          if (nextSel.has(hit.id)) nextSel.delete(hit.id);
          else nextSel.add(hit.id);
        } else if (!nextSel.has(hit.id)) {
          nextSel = new Set([hit.id]);
        }
        selectedSetRef.current = nextSel;
        onSelectionChange(Array.from(nextSel));
        dirtyRef.current = true;

        if (canEdit(session.role) && hit.type !== 'connector') {
          const byId = session.getObjectMap();
          const origins = Array.from(nextSel)
            .map((id) => byId.get(id))
            .filter((o): o is BoardObject => Boolean(o && o.type !== 'connector'))
            .map((o) => ({ id: o.id, x: o.x, y: o.y }));
          dragRef.current = { kind: 'move', startWX: wx, startWY: wy, origins };
        }
      } else {
        if (!e.shiftKey) onSelectionChange([]);
        dragRef.current = { kind: 'marquee', startWX: wx, startWY: wy, currWX: wx, currWY: wy };
      }
    };

    const onPointerMove = (e: React.PointerEvent) => {
      const { sx, sy, wx, wy } = getPointerCoords(e);
      session.sendCursor(wx, wy, Array.from(selectedSetRef.current));

      const drag = dragRef.current;
      if (!drag) return;

      if (drag.kind === 'pan') {
        const cam = cameraRef.current;
        cameraRef.current = {
          ...cam,
          x: drag.origCX - (sx - drag.startSX) / cam.zoom,
          y: drag.origCY - (sy - drag.startSY) / cam.zoom,
        };
        dirtyRef.current = true;
      } else if (drag.kind === 'move') {
        const dx = wx - drag.startWX;
        const dy = wy - drag.startWY;
        session.patchMany(
          drag.origins.map((o) => ({ id: o.id, patch: { x: o.x + dx, y: o.y + dy } })),
        );
      } else if (drag.kind === 'resize') {
        const next = applyResize(drag.orig, drag.handle, wx - drag.startWX, wy - drag.startWY);
        session.patchObject(drag.id, next);
      } else if (drag.kind === 'marquee' || drag.kind === 'connector') {
        drag.currWX = wx;
        drag.currWY = wy;
        dirtyRef.current = true;
      }
    };

    const onPointerUp = (e: React.PointerEvent) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag) return;

      if (drag.kind === 'marquee') {
        const rect: Rect = {
          x: Math.min(drag.startWX, drag.currWX),
          y: Math.min(drag.startWY, drag.currWY),
          w: Math.abs(drag.currWX - drag.startWX),
          h: Math.abs(drag.currWY - drag.startWY),
        };
        if (rect.w > 4 || rect.h > 4) {
          const byId = session.getObjectMap();
          const hitIds = session
            .getObjects()
            .filter((o) => o.type !== 'frame' && rectsIntersect(getObjectBox(o, byId), rect))
            .map((o) => o.id);
          onSelectionChange(hitIds);
        }
        dirtyRef.current = true;
      } else if (drag.kind === 'connector') {
        const { wx, wy } = getPointerCoords(e);
        const target = pickTopObject(wx, wy);
        if (target && target.type !== 'connector' && target.id !== drag.fromId) {
          const cid = `conn_${Math.random().toString(36).slice(2, 10)}`;
          session.createObject({
            id: cid,
            type: 'connector',
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            text: '',
            fromId: drag.fromId,
            toId: target.id,
            stroke: '#475569',
            strokeWidth: 2,
          });
          onSelectionChange([cid]);
          onToolChange('select');
        }
        dirtyRef.current = true;
      }
    };

    const onDoubleClick = (e: React.MouseEvent) => {
      const rect = containerRef.current!.getBoundingClientRect();
      const { x: wx, y: wy } = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, cameraRef.current);
      const hit = pickTopObject(wx, wy);
      if (hit) {
        openInlineEditor(hit);
      } else if (canEdit(session.role)) {
        const id = `obj_${Math.random().toString(36).slice(2, 10)}`;
        const created = session.createObject({
          id,
          type: 'sticky',
          x: wx - 110,
          y: wy - 75,
          w: 220,
          h: 150,
          text: '',
          ...DEFAULT_COLORS.sticky,
        });
        onSelectionChange([id]);
        openInlineEditor(created);
      }
    };

    const cursorStyle =
      tool === 'hand' || spaceDownRef.current
        ? 'grab'
        : tool === 'select'
          ? 'default'
          : 'crosshair';

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden select-none touch-none"
        style={{ cursor: cursorStyle }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        aria-label="Collaborative whiteboard canvas"
      >
        <canvas ref={canvasRef} className="block h-full w-full" />

        {editingId && editorRect && (
          <textarea
            ref={textareaRef}
            value={editingText}
            onChange={(e) => setEditingText(e.target.value)}
            onBlur={commitInlineEditor}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                commitInlineEditor();
              }
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                commitInlineEditor();
              }
            }}
            style={{
              position: 'absolute',
              left: editorRect.left,
              top: editorRect.top,
              width: editorRect.width,
              height: editorRect.height,
              fontSize: editorRect.fontSize,
              color: editorRect.color,
              backgroundColor: editorRect.bg,
            }}
            className="resize-none rounded-lg border-2 border-indigo-500 p-3 font-medium shadow-lg outline-none"
            aria-label="Edit object text"
          />
        )}
      </div>
    );
  },
);
