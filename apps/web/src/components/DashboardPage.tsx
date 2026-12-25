import React, { useEffect, useState } from 'react';
import {
  Bell,
  Clock,
  FolderPlus,
  Layers,
  LayoutGrid,
  LogOut,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { BOARD_TEMPLATES, type Board, type NotificationItem, type TemplateId, type User, type Workspace } from '@mirro/shared';
import { api, clearStoredAuth } from '../api/client';

interface DashboardPageProps {
  user: User;
  onOpenBoard: (boardId: string, token?: string) => void;
  onLogout: () => void;
}

export function DashboardPage({ user, onOpenBoard, onLogout }: DashboardPageProps) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWsId, setActiveWsId] = useState<string>('');
  const [boards, setBoards] = useState<Board[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotifs, setShowNotifs] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create board modal
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTemplate, setNewTemplate] = useState<TemplateId>('retrospective');
  const [creating, setCreating] = useState(false);

  // Create workspace input
  const [showNewWs, setShowNewWs] = useState(false);
  const [wsName, setWsName] = useState('');

  const loadData = async (wsId?: string) => {
    try {
      setError(null);
      const [wsRes, notifRes] = await Promise.all([api.listWorkspaces(), api.listNotifications()]);
      setWorkspaces(wsRes.workspaces);
      setNotifications(notifRes.items);
      setUnreadCount(notifRes.unreadCount);
      const targetWs = wsId || activeWsId || wsRes.workspaces[0]?.id || '';
      if (targetWs) {
        setActiveWsId(targetWs);
        const bRes = await api.listBoards(targetWs);
        setBoards(bRes.boards);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const handleSelectWs = async (wsId: string) => {
    setActiveWsId(wsId);
    try {
      const bRes = await api.listBoards(wsId);
      setBoards(bRes.boards);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load boards.');
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wsName.trim()) return;
    try {
      const res = await api.createWorkspace(wsName.trim());
      setWorkspaces((prev) => [...prev, res.workspace]);
      setWsName('');
      setShowNewWs(false);
      await handleSelectWs(res.workspace.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workspace.');
    }
  };

  const handleCreateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWsId || !newTitle.trim()) return;
    setCreating(true);
    try {
      const res = await api.createBoard(activeWsId, newTitle.trim(), newDesc.trim(), newTemplate);
      setShowCreate(false);
      setNewTitle('');
      setNewDesc('');
      onOpenBoard(res.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create board.');
    } finally {
      setCreating(false);
    }
  };

  const handleQuickTemplate = async (templateId: TemplateId, label: string) => {
    if (!activeWsId) return;
    try {
      const res = await api.createBoard(activeWsId, label, '', templateId);
      onOpenBoard(res.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create board from template.');
    }
  };

  const handleDeleteBoard = async (boardId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Delete this board and all its history?')) return;
    try {
      await api.deleteBoard(boardId);
      setBoards((prev) => prev.filter((b) => b.id !== boardId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete board.');
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    clearStoredAuth();
    onLogout();
  };

  return (
    <div className="flex h-screen bg-slate-50">
      {/* Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-200 px-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
            <Layers className="h-4 w-4" />
          </div>
          <span className="text-lg font-bold tracking-tight text-slate-900">Mirro</span>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Workspaces
            </span>
            <button
              onClick={() => setShowNewWs((v) => !v)}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              title="New workspace"
              aria-label="New workspace"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </div>

          {showNewWs && (
            <form onSubmit={handleCreateWorkspace} className="mb-2 flex gap-1 px-1">
              <input
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                placeholder="Workspace name"
                autoFocus
                className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 text-xs outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                className="rounded-md bg-indigo-600 px-2 py-1 text-xs font-medium text-white hover:bg-indigo-700"
              >
                Add
              </button>
            </form>
          )}

          <div className="space-y-0.5">
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                onClick={() => handleSelectWs(ws.id)}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm font-medium transition ${
                  ws.id === activeWsId
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="truncate">{ws.name}</span>
                <span className="ml-2 rounded-full bg-slate-200/70 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">
                  {ws.boardCount ?? 0}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-slate-200 p-3">
          <div className="flex items-center gap-2.5 rounded-lg p-2">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
              style={{ backgroundColor: user.avatarColor }}
            >
              {user.name.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-slate-900">{user.name}</div>
              <div className="truncate text-xs text-slate-500">{user.email}</div>
            </div>
            <button
              onClick={handleLogout}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-6">
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              {workspaces.find((w) => w.id === activeWsId)?.name ?? 'Boards'}
            </h1>
          </div>

          <div className="flex items-center gap-3">
            {/* Notifications bell */}
            <div className="relative">
              <button
                onClick={async () => {
                  setShowNotifs((v) => !v);
                  if (!showNotifs && unreadCount > 0) {
                    await api.markNotificationsRead();
                    setUnreadCount(0);
                    setNotifications((prev) =>
                      prev.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })),
                    );
                  }
                }}
                className="relative rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                    {unreadCount}
                  </span>
                )}
              </button>
              {showNotifs && (
                <div className="absolute right-0 top-12 z-30 w-80 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
                  <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Notifications
                  </div>
                  {notifications.length === 0 ? (
                    <div className="py-6 text-center text-sm text-slate-400">No notifications yet</div>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto">
                      {notifications.map((n) => (
                        <button
                          key={n.id}
                          onClick={() => onOpenBoard(n.boardId)}
                          className="w-full rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-left hover:bg-indigo-50"
                        >
                          <div className="text-xs font-semibold text-slate-900">{n.title}</div>
                          <div className="mt-0.5 line-clamp-2 text-xs text-slate-600">{n.body}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              onClick={() => setShowCreate(true)}
              className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              New board
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-6">
          {error && (
            <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {/* Templates Strip */}
          <section className="mb-8">
            <div className="mb-3 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-indigo-500" />
              <h2 className="text-sm font-semibold text-slate-700">Start from a template</h2>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {BOARD_TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => handleQuickTemplate(t.id, t.name)}
                  className="group flex flex-col items-start rounded-xl border border-slate-200 bg-white p-4 text-left transition hover:border-indigo-300 hover:shadow-md"
                >
                  <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 transition group-hover:bg-indigo-600 group-hover:text-white">
                    <LayoutGrid className="h-4 w-4" />
                  </div>
                  <div className="text-sm font-semibold text-slate-900">{t.name}</div>
                  <div className="mt-1 line-clamp-2 text-xs text-slate-500">{t.description}</div>
                </button>
              ))}
            </div>
          </section>

          {/* Boards Grid */}
          <section>
            <h2 className="mb-3 text-sm font-semibold text-slate-700">Your boards</h2>
            {loading ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-36 animate-pulse rounded-xl border border-slate-200 bg-white" />
                ))}
              </div>
            ) : boards.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white py-16 text-center">
                <Layers className="mb-3 h-10 w-10 text-slate-300" />
                <div className="text-sm font-semibold text-slate-700">No boards yet</div>
                <p className="mt-1 text-xs text-slate-500">
                  Create a blank board or choose a template above to get started.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {boards.map((board) => (
                  <div
                    key={board.id}
                    onClick={() => onOpenBoard(board.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && onOpenBoard(board.id)}
                    className="group relative flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 transition hover:border-indigo-300 hover:shadow-md"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="truncate text-base font-semibold text-slate-900 group-hover:text-indigo-700">
                          {board.title}
                        </h3>
                        {board.role === 'owner' && (
                          <button
                            onClick={(e) => handleDeleteBoard(board.id, e)}
                            className="rounded p-1 text-slate-300 opacity-0 transition hover:bg-red-50 hover:text-red-600 group-hover:opacity-100"
                            title="Delete board"
                            aria-label={`Delete ${board.title}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-slate-500">
                        {board.description || 'Collaborative infinite whiteboard'}
                      </p>
                    </div>
                    <div className="mt-5 flex items-center justify-between text-xs text-slate-400">
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {new Date(board.updatedAt).toLocaleDateString()}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium capitalize text-slate-600">
                        {board.role}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>

      {/* Create Board Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-slate-900">Create a new board</h3>
            <form onSubmit={handleCreateBoard} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Title</label>
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  required
                  autoFocus
                  placeholder="Q1 Architecture Review"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Description (optional)
                </label>
                <input
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="System design & retrospective notes"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Template</label>
                <select
                  value={newTemplate}
                  onChange={(e) => setNewTemplate(e.target.value as TemplateId)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500"
                >
                  {BOARD_TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                >
                  {creating ? 'Creating...' : 'Create board'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
