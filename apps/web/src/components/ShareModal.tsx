import React, { useState } from 'react';
import { Check, Copy, Link2, Trash2, UserPlus, X } from 'lucide-react';
import type { BoardMember, Role, ShareLink } from '@mirro/shared';

interface ShareModalProps {
  boardId: string;
  members: BoardMember[];
  shareLinks: ShareLink[];
  isOwner: boolean;
  onClose: () => void;
  onAddMember: (email: string, role: Role) => Promise<void>;
  onRemoveMember: (userId: string) => Promise<void>;
  onCreateLink: (permission: Exclude<Role, 'owner'>, label: string) => Promise<void>;
  onRevokeLink: (linkId: string) => Promise<void>;
}

export function ShareModal({
  boardId,
  members,
  shareLinks,
  isOwner,
  onClose,
  onAddMember,
  onRemoveMember,
  onCreateLink,
  onRevokeLink,
}: ShareModalProps) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [linkPerm, setLinkPerm] = useState<Exclude<Role, 'owner'>>('editor');
  const [linkLabel, setLinkLabel] = useState('Team link');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await onAddMember(email.trim(), role);
      setEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to invite member.');
    }
  };

  const handleCopy = (link: ShareLink) => {
    const url = `${window.location.origin}/#/board/${boardId}?shareToken=${link.token}`;
    void navigator.clipboard?.writeText(url);
    setCopiedId(link.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-xs">
      <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-slate-900">Share board</h3>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        {isOwner && (
          <form onSubmit={handleInvite} className="mt-4 flex gap-2">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@company.com"
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-indigo-500"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className="rounded-lg border border-slate-300 px-2 py-2 text-xs outline-none"
            >
              <option value="editor">Editor</option>
              <option value="commenter">Commenter</option>
              <option value="viewer">Viewer</option>
              <option value="owner">Owner</option>
            </select>
            <button
              type="submit"
              className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Add
            </button>
          </form>
        )}

        <div className="mt-5">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Members ({members.length})
          </div>
          <div className="space-y-2">
            {members.map((m) => (
              <div key={m.userId} className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                <div className="flex items-center gap-2.5">
                  <div
                    className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white"
                    style={{ backgroundColor: m.avatarColor }}
                  >
                    {m.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-900">{m.name}</div>
                    <div className="text-[11px] text-slate-500">{m.email}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium capitalize text-slate-600 border border-slate-200">
                    {m.role}
                  </span>
                  {isOwner && m.role !== 'owner' && (
                    <button
                      onClick={() => void onRemoveMember(m.userId)}
                      className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      aria-label={`Remove ${m.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {isOwner && (
          <div className="mt-6 border-t border-slate-200 pt-5">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Link2 className="h-3.5 w-3.5" />
              Share Links
            </div>
            <div className="flex gap-2">
              <input
                value={linkLabel}
                onChange={(e) => setLinkLabel(e.target.value)}
                placeholder="Link label"
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs outline-none focus:border-indigo-500"
              />
              <select
                value={linkPerm}
                onChange={(e) => setLinkPerm(e.target.value as Exclude<Role, 'owner'>)}
                className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs outline-none"
              >
                <option value="viewer">Can view</option>
                <option value="commenter">Can comment</option>
                <option value="editor">Can edit</option>
              </select>
              <button
                type="button"
                onClick={() => void onCreateLink(linkPerm, linkLabel.trim() || 'Shared link')}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
              >
                Create
              </button>
            </div>

            <div className="mt-3 space-y-2">
              {shareLinks.filter((l) => !l.revokedAt).map((link) => (
                <div key={link.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-800">{link.label}</div>
                    <div className="text-[11px] capitalize text-slate-500">{link.permission} access</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopy(link)}
                      className="flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      {copiedId === link.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {copiedId === link.id ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onRevokeLink(link.id)}
                      className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      title="Revoke link"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
