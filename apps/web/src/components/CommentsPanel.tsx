import React, { useState } from 'react';
import { CheckCircle2, MessageSquare, RotateCcw, Send, Sparkles } from 'lucide-react';
import type { BoardMember, CommentThread } from '@mirro/shared';

interface CommentsPanelProps {
  comments: CommentThread[];
  members: BoardMember[];
  selectedObjectId: string | null;
  canComment: boolean;
  onAddComment: (objectId: string | null, body: string) => Promise<void>;
  onReply: (commentId: string, body: string) => Promise<void>;
  onToggleResolve: (commentId: string, resolved: boolean) => Promise<void>;
}

export function CommentsPanel({
  comments,
  members,
  selectedObjectId,
  canComment,
  onAddComment,
  onReply,
  onToggleResolve,
}: CommentsPanelProps) {
  const [newBody, setNewBody] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [showResolved, setShowResolved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [attachToSelected, setAttachToSelected] = useState(true);

  const visible = comments.filter((c) => (showResolved ? true : !c.resolved));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBody.trim()) return;
    setSubmitting(true);
    try {
      await onAddComment(attachToSelected && selectedObjectId ? selectedObjectId : null, newBody.trim());
      setNewBody('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReplySubmit = async (commentId: string) => {
    const body = (replyDrafts[commentId] ?? '').trim();
    if (!body) return;
    await onReply(commentId, body);
    setReplyDrafts((prev) => ({ ...prev, [commentId]: '' }));
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
        <span className="text-xs font-semibold text-slate-600">
          {visible.length} {showResolved ? 'total' : 'open'} thread{visible.length === 1 ? '' : 's'}
        </span>
        <button
          type="button"
          onClick={() => setShowResolved((v) => !v)}
          className="text-xs font-medium text-indigo-600 hover:underline"
        >
          {showResolved ? 'Hide resolved' : 'Show resolved'}
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center text-slate-400">
            <MessageSquare className="mb-2 h-8 w-8 opacity-40" />
            <p className="text-xs font-medium">No comments yet</p>
            <p className="mt-1 text-[11px]">Use @name to mention teammates</p>
          </div>
        ) : (
          visible.map((c) => (
            <div
              key={c.id}
              className={`rounded-xl border p-3 ${
                c.isAi
                  ? 'border-violet-200 bg-violet-50/60'
                  : c.resolved
                    ? 'border-slate-200 bg-slate-50 opacity-75'
                    : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                    style={{ backgroundColor: c.authorColor }}
                  >
                    {c.isAi ? <Sparkles className="h-3 w-3" /> : c.authorName.slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-900">{c.authorName}</div>
                    <div className="text-[10px] text-slate-400">
                      {new Date(c.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      {c.objectId ? ` • pinned` : ' • board'}
                    </div>
                  </div>
                </div>
                {canComment && (
                  <button
                    type="button"
                    onClick={() => onToggleResolve(c.id, !c.resolved)}
                    title={c.resolved ? 'Reopen thread' : 'Resolve thread'}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-emerald-600"
                  >
                    {c.resolved ? (
                      <RotateCcw className="h-3.5 w-3.5" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>

              <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-700">{c.body}</p>

              {c.replies.length > 0 && (
                <div className="mt-2.5 space-y-2 border-l-2 border-slate-200 pl-2.5">
                  {c.replies.map((r) => (
                    <div key={r.id}>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-semibold text-slate-800">{r.authorName}</span>
                        <span className="text-[10px] text-slate-400">
                          {new Date(r.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600">{r.body}</p>
                    </div>
                  ))}
                </div>
              )}

              {canComment && !c.resolved && (
                <div className="mt-2.5 flex gap-1.5">
                  <input
                    value={replyDrafts[c.id] ?? ''}
                    onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                    onKeyDown={(e) => e.key === 'Enter' && void handleReplySubmit(c.id)}
                    placeholder="Reply..."
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs outline-none focus:border-indigo-400 focus:bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => void handleReplySubmit(c.id)}
                    className="rounded-lg bg-slate-900 px-2 text-white hover:bg-slate-700"
                    aria-label="Send reply"
                  >
                    <Send className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {canComment ? (
        <form onSubmit={handleCreate} className="border-t border-slate-200 bg-white p-3">
          {selectedObjectId && (
            <label className="mb-1.5 flex items-center gap-1.5 text-[11px] text-slate-500">
              <input
                type="checkbox"
                checked={attachToSelected}
                onChange={(e) => setAttachToSelected(e.target.checked)}
                className="rounded border-slate-300"
              />
              Anchor to selected object
            </label>
          )}
          {members.length > 0 && (
            <div className="mb-1.5 flex flex-wrap gap-1">
              {members.slice(0, 4).map((m) => (
                <button
                  key={m.userId}
                  type="button"
                  onClick={() => setNewBody((prev) => `${prev}@${m.name.split(' ')[0]} `)}
                  className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-indigo-50 hover:text-indigo-700"
                >
                  @{m.name.split(' ')[0]}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <input
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              placeholder="Add a comment... (@mention)"
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 py-2 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
            />
            <button
              type="submit"
              disabled={submitting || !newBody.trim()}
              className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Post
            </button>
          </div>
        </form>
      ) : (
        <div className="border-t border-slate-200 bg-slate-50 px-3 py-2.5 text-center text-xs text-slate-500">
          View-only access — commenting is disabled.
        </div>
      )}
    </div>
  );
}
