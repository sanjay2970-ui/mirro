import React, { useState } from 'react';
import {
  FileText,
  GitBranch,
  LayoutGrid,
  Loader2,
  MessageSquareQuote,
  Sparkles,
  Undo2,
} from 'lucide-react';
import type { AIJob, AIJobType } from '@mirro/shared';

interface AiFacilitatorPanelProps {
  jobs: AIJob[];
  selectedStickyCount: number;
  canEdit: boolean;
  canComment: boolean;
  onRunJob: (type: AIJobType, prompt: string) => Promise<void>;
  onUndoJob: (jobId: string) => Promise<void>;
}

export function AiFacilitatorPanel({
  jobs,
  selectedStickyCount,
  canEdit,
  canComment,
  onRunJob,
  onUndoJob,
}: AiFacilitatorPanelProps) {
  const [prompt, setPrompt] = useState('Draw the architecture of a URL shortener');
  const [submitting, setSubmitting] = useState<string | null>(null);

  const run = async (type: AIJobType, p = '') => {
    setSubmitting(type);
    try {
      await onRunJob(type, p);
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="space-y-3 border-b border-slate-200 p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-700">
          <Sparkles className="h-3.5 w-3.5" />
          AI Facilitator Actions
        </div>

        {/* A. Cluster sticky notes */}
        <button
          type="button"
          disabled={!canEdit || submitting !== null}
          onClick={() => void run('cluster', '')}
          className="flex w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-violet-300 hover:bg-violet-50/40 disabled:opacity-50"
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
            <LayoutGrid className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-900">Cluster Sticky Notes</div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {selectedStickyCount > 0
                ? `Group ${selectedStickyCount} selected sticky note${selectedStickyCount === 1 ? '' : 's'} into themes.`
                : 'Group all sticky notes on the board into labeled theme frames.'}
            </div>
          </div>
        </button>

        {/* B. Text to diagram */}
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="mb-2 flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-100 text-indigo-700">
              <GitBranch className="h-4 w-4" />
            </div>
            <div className="text-xs font-semibold text-slate-900">Text to Diagram</div>
          </div>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={2}
            placeholder="Draw the architecture of a URL shortener"
            className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs outline-none focus:border-indigo-400 focus:bg-white"
          />
          <button
            type="button"
            disabled={!canEdit || !prompt.trim() || submitting !== null}
            onClick={() => void run('diagram', prompt)}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {submitting === 'diagram' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Generate diagram
          </button>
        </div>

        {/* C. Board summary */}
        <button
          type="button"
          disabled={!canEdit || submitting !== null}
          onClick={() => void run('summary', '')}
          className="flex w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-violet-300 hover:bg-violet-50/40 disabled:opacity-50"
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
            <FileText className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-900">Summarize Board</div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Extract key decisions & action items as editable canvas cards.
            </div>
          </div>
        </button>

        {/* Bonus: AI Critique */}
        <button
          type="button"
          disabled={!canComment || submitting !== null}
          onClick={() => void run('critique', '')}
          className="flex w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-violet-300 hover:bg-violet-50/40 disabled:opacity-50"
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
            <MessageSquareQuote className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-900">AI Critique (Comments)</div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Post constructive review comments anchored to board objects.
            </div>
          </div>
        </button>
      </div>

      {/* Job History & Progress */}
      <div className="flex-1 space-y-2 p-3">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Job History
        </div>
        {jobs.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">
            Run an action above to queue a background AI job.
          </p>
        ) : (
          jobs.map((j) => (
            <div key={j.id} className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold capitalize text-slate-900">{j.type}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                    j.status === 'completed'
                      ? 'bg-emerald-100 text-emerald-700'
                      : j.status === 'failed'
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-indigo-100 text-indigo-700'
                  }`}
                >
                  {j.status}
                </span>
              </div>

              {(j.status === 'queued' || j.status === 'running') && (
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-indigo-500 transition-all duration-300"
                    style={{ width: `${Math.max(10, j.progress)}%` }}
                  />
                </div>
              )}

              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
                {j.error || j.resultSummary || j.statusMessage}
              </p>

              <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400">
                <span>{j.provider}</span>
                {j.status === 'completed' && j.inverse && !j.undoneAt && canEdit && (
                  <button
                    type="button"
                    onClick={() => void onUndoJob(j.id)}
                    className="flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
                  >
                    <Undo2 className="h-3 w-3" />
                    Undo AI
                  </button>
                )}
                {j.undoneAt && <span className="italic text-slate-400">Undone</span>}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
