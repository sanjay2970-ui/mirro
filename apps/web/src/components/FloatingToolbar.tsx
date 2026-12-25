import React from 'react';
import {
  ArrowRight,
  Circle,
  Frame,
  Hand,
  Mic,
  MicOff,
  MousePointer2,
  Square,
  StickyNote,
  Type,
  LayoutTemplate,
} from 'lucide-react';
import type { ToolMode } from '../canvas/CanvasEngine';

interface FloatingToolbarProps {
  tool: ToolMode;
  onToolChange: (tool: ToolMode) => void;
  canEdit: boolean;
  isRecordingVoice: boolean;
  voiceSupported: boolean;
  onToggleVoice: () => void;
  onInsertTemplate: (id: 'retrospective' | 'user_journey' | 'system_design') => void;
}

const TOOLS: Array<{ id: ToolMode; label: string; shortcut: string; icon: React.ReactNode; editOnly?: boolean }> = [
  { id: 'select', label: 'Select', shortcut: 'V', icon: <MousePointer2 className="h-4 w-4" /> },
  { id: 'hand', label: 'Pan', shortcut: 'H', icon: <Hand className="h-4 w-4" /> },
  { id: 'sticky', label: 'Sticky note', shortcut: 'S', icon: <StickyNote className="h-4 w-4" />, editOnly: true },
  { id: 'rect', label: 'Rectangle', shortcut: 'R', icon: <Square className="h-4 w-4" />, editOnly: true },
  { id: 'ellipse', label: 'Ellipse', shortcut: 'E', icon: <Circle className="h-4 w-4" />, editOnly: true },
  { id: 'text', label: 'Text', shortcut: 'T', icon: <Type className="h-4 w-4" />, editOnly: true },
  { id: 'connector', label: 'Connector', shortcut: 'C', icon: <ArrowRight className="h-4 w-4" />, editOnly: true },
  { id: 'frame', label: 'Frame', shortcut: 'F', icon: <Frame className="h-4 w-4" />, editOnly: true },
];

export function FloatingToolbar({
  tool,
  onToolChange,
  canEdit,
  isRecordingVoice,
  voiceSupported,
  onToggleVoice,
  onInsertTemplate,
}: FloatingToolbarProps) {
  const [showTemplates, setShowTemplates] = React.useState(false);

  return (
    <div className="pointer-events-auto fixed bottom-5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-slate-200/90 bg-white/95 p-1.5 shadow-xl shadow-slate-900/10 backdrop-blur-md">
      {TOOLS.map((item) => {
        const disabled = Boolean(item.editOnly && !canEdit);
        const active = tool === item.id;
        return (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            onClick={() => onToolChange(item.id)}
            title={`${item.label} (${item.shortcut})`}
            aria-label={item.label}
            aria-pressed={active}
            className={`group relative flex h-10 w-10 items-center justify-center rounded-xl transition ${
              active
                ? 'bg-indigo-600 text-white shadow-sm'
                : disabled
                  ? 'text-slate-300'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {item.icon}
          </button>
        );
      })}

      <div className="mx-1 h-6 w-px bg-slate-200" />

      {/* Templates dropdown */}
      <div className="relative">
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => setShowTemplates((v) => !v)}
          title="Insert template"
          aria-label="Insert template"
          className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
            !canEdit ? 'text-slate-300' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <LayoutTemplate className="h-4 w-4" />
        </button>
        {showTemplates && (
          <div className="absolute bottom-13 left-1/2 z-30 w-52 -translate-x-1/2 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
            <button
              type="button"
              onClick={() => {
                onInsertTemplate('retrospective');
                setShowTemplates(false);
              }}
              className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
            >
              Sprint Retrospective
            </button>
            <button
              type="button"
              onClick={() => {
                onInsertTemplate('user_journey');
                setShowTemplates(false);
              }}
              className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
            >
              User Journey Map
            </button>
            <button
              type="button"
              onClick={() => {
                onInsertTemplate('system_design');
                setShowTemplates(false);
              }}
              className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
            >
              System Design Blueprint
            </button>
          </div>
        )}
      </div>

      {/* Voice to sticky notes */}
      <button
        type="button"
        disabled={!canEdit}
        onClick={onToggleVoice}
        title={
          !voiceSupported
            ? 'Voice input unavailable in this browser'
            : isRecordingVoice
              ? 'Stop voice note recording'
              : 'Voice to sticky note'
        }
        aria-label="Voice to sticky note"
        className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
          isRecordingVoice
            ? 'animate-pulse bg-rose-500 text-white shadow-sm'
            : !canEdit
              ? 'text-slate-300'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
        }`}
      >
        {isRecordingVoice ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
      </button>
    </div>
  );
}
