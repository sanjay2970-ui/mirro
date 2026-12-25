import React, { useState } from 'react';
import { History, RotateCcw, Save } from 'lucide-react';
import type { BoardVersion } from '@mirro/shared';

interface VersionHistoryPanelProps {
  versions: BoardVersion[];
  canEdit: boolean;
  onSaveVersion: (label: string) => Promise<void>;
  onRestoreVersion: (versionId: string) => Promise<void>;
}

export function VersionHistoryPanel({
  versions,
  canEdit,
  onSaveVersion,
  onRestoreVersion,
}: VersionHistoryPanelProps) {
  const [label, setLabel] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyId('save');
    try {
      await onSaveVersion(label.trim() || `Checkpoint ${new Date().toLocaleTimeString()}`);
      setLabel('');
    } finally {
      setBusyId(null);
    }
  };

  const handleRestore = async (id: string) => {
    setBusyId(id);
    try {
      await onRestoreVersion(id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {canEdit && (
        <form onSubmit={handleSave} className="border-b border-slate-200 p-3">
          <div className="flex gap-2">
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Checkpoint label..."
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={busyId !== null}
              className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
          </div>
        </form>
      )}

      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {versions.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center text-slate-400">
            <History className="mb-2 h-8 w-8 opacity-40" />
            <p className="text-xs font-medium">No snapshots yet</p>
          </div>
        ) : (
          versions.map((v) => (
            <div key={v.id} className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-slate-900">{v.label}</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    {v.authorName} • {new Date(v.createdAt).toLocaleString()}
                  </div>
                  <div className="mt-1 flex gap-2 text-[10px] text-slate-400">
                    <span>{v.objectCount} objects</span>
                    <span>•</span>
                    <span>{(v.byteSize / 1024).toFixed(1)} KB</span>
                  </div>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void handleRestore(v.id)}
                    className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {busyId === v.id ? '...' : 'Restore'}
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
