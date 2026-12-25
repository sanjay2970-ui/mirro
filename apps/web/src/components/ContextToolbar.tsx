import { Copy, MessageSquarePlus, Sparkles, Trash2 } from 'lucide-react';
import type { BoardObject } from '@mirro/shared';

interface ContextToolbarProps {
  selectedObjects: BoardObject[];
  canEdit: boolean;
  canComment: boolean;
  onUpdateColor: (fill: string, stroke: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onComment: () => void;
  onClusterSelected: () => void;
}

const SWATCHES = [
  { fill: '#FEF08A', stroke: '#EAB308', label: 'Yellow' },
  { fill: '#BBF7D0', stroke: '#22C55E', label: 'Green' },
  { fill: '#DBEAFE', stroke: '#3B82F6', label: 'Blue' },
  { fill: '#F3E8FF', stroke: '#A855F7', label: 'Purple' },
  { fill: '#FCE7F3', stroke: '#EC4899', label: 'Pink' },
  { fill: '#FFFFFF', stroke: '#4F46E5', label: 'White' },
  { fill: '#FEE2E2', stroke: '#EF4444', label: 'Red' },
];

export function ContextToolbar({
  selectedObjects,
  canEdit,
  canComment,
  onUpdateColor,
  onDuplicate,
  onDelete,
  onComment,
  onClusterSelected,
}: ContextToolbarProps) {
  if (selectedObjects.length === 0) return null;
  const stickyCount = selectedObjects.filter((o) => o.type === 'sticky').length;

  return (
    <div className="pointer-events-auto fixed left-1/2 top-20 z-20 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-1.5 shadow-lg backdrop-blur-md">
      <span className="text-xs font-semibold text-slate-500">
        {selectedObjects.length === 1
          ? selectedObjects[0].type
          : `${selectedObjects.length} selected`}
      </span>

      {canEdit && (
        <>
          <div className="h-5 w-px bg-slate-200" />
          <div className="flex items-center gap-1">
            {SWATCHES.map((s) => (
              <button
                key={s.fill}
                type="button"
                onClick={() => onUpdateColor(s.fill, s.stroke)}
                title={s.label}
                aria-label={`Set color ${s.label}`}
                style={{ backgroundColor: s.fill, borderColor: s.stroke }}
                className="h-5 w-5 rounded-full border transition hover:scale-110"
              />
            ))}
          </div>
        </>
      )}

      <div className="h-5 w-px bg-slate-200" />

      {stickyCount >= 2 && canEdit && (
        <button
          type="button"
          onClick={onClusterSelected}
          className="flex items-center gap-1 rounded-lg bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700 hover:bg-violet-100"
        >
          <Sparkles className="h-3.5 w-3.5" />
          AI Cluster
        </button>
      )}

      {selectedObjects.length === 1 && canComment && (
        <button
          type="button"
          onClick={onComment}
          title="Comment on object"
          className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
        >
          <MessageSquarePlus className="h-4 w-4" />
        </button>
      )}

      {canEdit && (
        <>
          <button
            type="button"
            onClick={onDuplicate}
            title="Duplicate (Ctrl+D)"
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
          >
            <Copy className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            title="Delete"
            className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </>
      )}
    </div>
  );
}
