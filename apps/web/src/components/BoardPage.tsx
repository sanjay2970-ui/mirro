import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  History,
  Maximize2,
  MessageSquare,
  Minus,
  Plus,
  Redo2,
  Share2,
  Sparkles,
  Undo2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  canComment as roleCanComment,
  canEdit as roleCanEdit,
  canManage as roleCanManage,
  DEFAULT_COLORS,
  type AIJob,
  type AIJobType,
  type Board,
  type BoardMember,
  type BoardVersion,
  type CommentThread,
  type PresenceCursor,
  type Role,
  type ShareLink,
} from '@mirro/shared';
import { api, resolveAuthToken } from '../api/client';
import { CanvasEngine, type CanvasEngineHandle, type ToolMode } from '../canvas/CanvasEngine';
import { exportBoardAsPDF, exportBoardAsPNG, exportBoardAsSVG } from '../canvas/export';
import { BoardSessionController, type ConnectionState } from '../store/boardSession';
import { AiFacilitatorPanel } from './AiFacilitatorPanel';
import { CommentsPanel } from './CommentsPanel';
import { ContextToolbar } from './ContextToolbar';
import { FloatingToolbar } from './FloatingToolbar';
import { ShareModal } from './ShareModal';
import { VersionHistoryPanel } from './VersionHistoryPanel';

interface BoardPageProps {
  boardId: string;
  tokenOverride?: string | null;
  shareToken?: string | null;
  onBack: () => void;
}

type SideTab = 'ai' | 'comments' | 'history' | null;

export function BoardPage({ boardId, tokenOverride, shareToken, onBack }: BoardPageProps) {
  const canvasRef = useRef<CanvasEngineHandle>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [role, setRole] = useState<Role>('viewer');
  const [members, setMembers] = useState<BoardMember[]>([]);
  const [shareLinks, setShareLinks] = useState<ShareLink[]>([]);
  const [session, setSession] = useState<BoardSessionController | null>(null);

  const [connState, setConnState] = useState<ConnectionState>('connecting');
  const [cursors, setCursors] = useState<PresenceCursor[]>([]);
  const [tool, setTool] = useState<ToolMode>('select');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [zoom, setZoom] = useState(1);

  const [activeTab, setActiveTab] = useState<SideTab>('ai');
  const [showShare, setShowShare] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [comments, setComments] = useState<CommentThread[]>([]);
  const [versions, setVersions] = useState<BoardVersion[]>([]);
  const [aiJobs, setAiJobs] = useState<AIJob[]>([]);

  // Voice recognition state
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const recognitionRef = useRef<any>(null);
  const voiceSupported =
    typeof window !== 'undefined' &&
    Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const authOpts = useMemo(
    () => ({ token: tokenOverride, shareToken }),
    [tokenOverride, shareToken],
  );

  // Load board metadata + establish CRDT WebSocket session
  useEffect(() => {
    let active = true;
    let ctrl: BoardSessionController | null = null;

    setLoading(true);
    setLoadError(null);

    void (async () => {
      try {
        const meta = await api.getBoard(boardId, tokenOverride, shareToken);
        if (!active) return;

        setBoard(meta.board);
        setRole(meta.role);
        setMembers(meta.members);
        setShareLinks(meta.shareLinks);

        const effectiveToken = resolveAuthToken(tokenOverride, shareToken);
        ctrl = new BoardSessionController(
          boardId,
          {
            role: meta.role,
            userId: meta.currentUser.id,
            userName: meta.currentUser.name,
            userColor: meta.currentUser.color,
            token: effectiveToken,
            shareToken,
          },
          { token: tokenOverride ?? undefined, shareToken: shareToken ?? undefined },
        );
        setSession(ctrl);

        const [cRes, vRes, jRes] = await Promise.all([
          api.listComments(boardId, tokenOverride, shareToken),
          api.listVersions(boardId, tokenOverride, shareToken),
          api.listAiJobs(boardId, tokenOverride, shareToken),
        ]);
        if (!active) return;
        setComments(cRes.comments);
        setVersions(vRes.versions);
        setAiJobs(jRes.jobs);
      } catch (err) {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to open board.');
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      ctrl?.destroy();
    };
  }, [boardId, tokenOverride, shareToken]);

  // Subscribe to session state, presence & realtime events
  useEffect(() => {
    if (!session) return;
    const unsubState = session.onState(() => {
      setConnState(session.connectionState);
      if (session.lastError) showToast(session.lastError);
    });
    const unsubPresence = session.onPresence(() => {
      setCursors(Array.from(session.cursors.values()));
    });
    const unsubEvent = session.onEvent(async (event) => {
      if (event === 'comments_updated') {
        const r = await api.listComments(boardId, tokenOverride, shareToken);
        setComments(r.comments);
      } else if (event === 'version_restored') {
        const r = await api.listVersions(boardId, tokenOverride, shareToken);
        setVersions(r.versions);
        showToast('Board version restored & synced');
      } else if (event === 'ai_job_updated') {
        const r = await api.listAiJobs(boardId, tokenOverride, shareToken);
        setAiJobs(r.jobs);
      }
    });

    // Wire Ctrl+Z fallback to undo latest AI job by current user
    session.undoAiCallback = async () => {
      const latestUndoable = aiJobs.find(
        (j) => j.status === 'completed' && j.inverse && !j.undoneAt && j.initiatingUserId === session.userId,
      );
      if (!latestUndoable) return false;
      await api.undoAiJob(boardId, latestUndoable.id, tokenOverride, shareToken);
      const r = await api.listAiJobs(boardId, tokenOverride, shareToken);
      setAiJobs(r.jobs);
      showToast(`Undid AI ${latestUndoable.type} action`);
      return true;
    };

    return () => {
      unsubState();
      unsubPresence();
      unsubEvent();
    };
  }, [session, boardId, tokenOverride, shareToken, aiJobs]);

  // Poll running AI jobs lightly as backup if WS event missed
  useEffect(() => {
    const hasActive = aiJobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!hasActive) return;
    const t = window.setInterval(async () => {
      try {
        const r = await api.listAiJobs(boardId, tokenOverride, shareToken);
        setAiJobs(r.jobs);
      } catch {
        // ignore
      }
    }, 1000);
    return () => clearInterval(t);
  }, [aiJobs, boardId, tokenOverride, shareToken]);

  const canEdit = roleCanEdit(role);
  const canComment = roleCanComment(role);
  const isOwner = roleCanManage(role);

  const selectedObjects = useMemo(() => {
    if (!session || selectedIds.length === 0) return [];
    const byId = session.getObjectMap();
    return selectedIds.map((id) => byId.get(id)).filter((o): o is NonNullable<typeof o> => Boolean(o));
  }, [session, selectedIds]);

  const commentCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.resolved || !c.objectId) continue;
      map.set(c.objectId, (map.get(c.objectId) ?? 0) + 1);
    }
    return map;
  }, [comments]);

  const handleToggleVoice = () => {
    if (!voiceSupported) {
      showToast('Speech recognition is not supported in this browser.');
      return;
    }
    if (isRecordingVoice) {
      recognitionRef.current?.stop();
      setIsRecordingVoice(false);
      return;
    }
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (event: any) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (transcript && session && canEdit) {
        const center = canvasRef.current?.getCameraCenter() ?? { x: 200, y: 200 };
        const id = `voice_${Math.random().toString(36).slice(2, 9)}`;
        session.createObject({
          id,
          type: 'sticky',
          x: center.x - 110 + (Math.random() - 0.5) * 80,
          y: center.y - 75 + (Math.random() - 0.5) * 80,
          w: 220,
          h: 150,
          text: transcript,
          ...DEFAULT_COLORS.sticky,
        });
        showToast('Created sticky note from voice');
      }
    };
    rec.onerror = () => {
      setIsRecordingVoice(false);
      showToast('Voice recognition stopped');
    };
    rec.onend = () => setIsRecordingVoice(false);
    recognitionRef.current = rec;
    rec.start();
    setIsRecordingVoice(true);
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-200 border-t-indigo-600" />
          <span className="text-sm font-medium text-slate-600">Loading collaborative board...</span>
        </div>
      </div>
    );
  }

  if (loadError || !board || !session) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <h2 className="text-lg font-bold text-slate-900">Unable to open board</h2>
          <p className="mt-2 text-sm text-slate-500">{loadError || 'Board not found or access denied.'}</p>
          <button
            onClick={onBack}
            className="mt-5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Back to dashboard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-50">
      {/* Top Floating Bar */}
      <header className="pointer-events-none fixed left-3 right-3 top-3 z-20 flex items-center justify-between gap-2">
        {/* Left: Brand / Title / Sync */}
        <div className="pointer-events-auto flex items-center gap-2 rounded-2xl border border-slate-200/90 bg-white/95 px-2.5 py-1.5 shadow-lg shadow-slate-900/5 backdrop-blur-md">
          <button
            onClick={onBack}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            title="Back to dashboard"
            aria-label="Back to dashboard"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="h-5 w-px bg-slate-200" />
          <span className="max-w-44 truncate text-sm font-semibold text-slate-900 sm:max-w-64">
            {board.title}
          </span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-600">
            {role}
          </span>
          <span
            className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              connState === 'connected'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-700'
            }`}
            title={`Realtime status: ${connState}`}
          >
            {connState === 'connected' ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {connState === 'connected' ? 'Live' : connState}
          </span>
        </div>

        {/* Right: Collaborators, Undo/Redo, Export, Share, Side Panel Toggles */}
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-2xl border border-slate-200/90 bg-white/95 px-2 py-1.5 shadow-lg shadow-slate-900/5 backdrop-blur-md">
          {/* Live Collaborator Avatars */}
          <div className="hidden items-center -space-x-1.5 pr-1 sm:flex">
            <div
              className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white text-[10px] font-bold text-white"
              style={{ backgroundColor: session.userColor }}
              title={`${session.userName} (you)`}
            >
              {session.userName.slice(0, 2).toUpperCase()}
            </div>
            {cursors.slice(0, 5).map((c) => (
              <div
                key={c.userId}
                className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white text-[10px] font-bold text-white"
                style={{ backgroundColor: c.color }}
                title={`${c.name} (${c.role})`}
              >
                {c.name.slice(0, 2).toUpperCase()}
              </div>
            ))}
            {cursors.length > 5 && (
              <div className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-slate-200 text-[10px] font-bold text-slate-700">
                +{cursors.length - 5}
              </div>
            )}
          </div>

          {canEdit && (
            <>
              <button
                onClick={() => void session.undo()}
                title="Undo (Ctrl+Z)"
                aria-label="Undo"
                className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
              >
                <Undo2 className="h-4 w-4" />
              </button>
              <button
                onClick={() => session.redo()}
                title="Redo (Ctrl+Shift+Z)"
                aria-label="Redo"
                className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
              >
                <Redo2 className="h-4 w-4" />
              </button>
              <div className="mx-0.5 h-5 w-px bg-slate-200" />
            </>
          )}

          {/* Export dropdown */}
          <div className="relative">
            <button
              onClick={() => setShowExport((v) => !v)}
              title="Export board"
              aria-label="Export board"
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
            >
              <Download className="h-4 w-4" />
            </button>
            {showExport && (
              <div className="absolute right-0 top-10 z-30 w-36 rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
                <button
                  onClick={() => {
                    exportBoardAsSVG(session.getObjects(), board.title);
                    setShowExport(false);
                  }}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Export SVG
                </button>
                <button
                  onClick={() => {
                    exportBoardAsPNG(session.getObjects(), board.title);
                    setShowExport(false);
                  }}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Export PNG
                </button>
                <button
                  onClick={() => {
                    exportBoardAsPDF(session.getObjects(), board.title);
                    setShowExport(false);
                  }}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Export PDF
                </button>
              </div>
            )}
          </div>

          <button
            onClick={() => setActiveTab((t) => (t === 'ai' ? null : 'ai'))}
            className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'ai' ? 'bg-violet-600 text-white' : 'text-violet-700 hover:bg-violet-50'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">AI</span>
          </button>

          <button
            onClick={() => setActiveTab((t) => (t === 'comments' ? null : 'comments'))}
            className={`rounded-lg p-1.5 transition ${
              activeTab === 'comments' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
            title="Comments"
            aria-label="Comments"
          >
            <MessageSquare className="h-4 w-4" />
          </button>

          <button
            onClick={() => setActiveTab((t) => (t === 'history' ? null : 'history'))}
            className={`rounded-lg p-1.5 transition ${
              activeTab === 'history' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
            title="Version history"
            aria-label="Version history"
          >
            <History className="h-4 w-4" />
          </button>

          {!authOpts.shareToken && (
            <button
              onClick={() => setShowShare(true)}
              className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Share</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Infinite Canvas */}
      <CanvasEngine
        ref={canvasRef}
        session={session}
        tool={tool}
        onToolChange={setTool}
        selectedIds={selectedIds}
        onSelectionChange={setSelectedIds}
        commentCounts={commentCounts}
        onOpenCommentsForObject={(objId) => {
          setSelectedIds([objId]);
          setActiveTab('comments');
        }}
        onZoomChange={setZoom}
      />

      {/* Contextual Object Toolbar */}
      <ContextToolbar
        selectedObjects={selectedObjects}
        canEdit={canEdit}
        canComment={canComment}
        onUpdateColor={(fill, stroke) => {
          session.patchMany(selectedIds.map((id) => ({ id, patch: { fill, stroke } })));
        }}
        onDuplicate={() => {
          const byId = session.getObjectMap();
          const newIds: string[] = [];
          for (const id of selectedIds) {
            const orig = byId.get(id);
            if (!orig) continue;
            const nid = `obj_${Math.random().toString(36).slice(2, 10)}`;
            session.createObject({ ...orig, id: nid, x: orig.x + 28, y: orig.y + 28 });
            newIds.push(nid);
          }
          setSelectedIds(newIds);
        }}
        onDelete={() => {
          session.deleteObjects(selectedIds);
          setSelectedIds([]);
        }}
        onComment={() => setActiveTab('comments')}
        onClusterSelected={async () => {
          setActiveTab('ai');
          await api.createAiJob(boardId, 'cluster', '', selectedIds, tokenOverride, shareToken);
          const r = await api.listAiJobs(boardId, tokenOverride, shareToken);
          setAiJobs(r.jobs);
          showToast('Queued AI clustering job');
        }}
      />

      {/* Floating Bottom Creation Toolbar */}
      <FloatingToolbar
        tool={tool}
        onToolChange={setTool}
        canEdit={canEdit}
        isRecordingVoice={isRecordingVoice}
        voiceSupported={voiceSupported}
        onToggleVoice={handleToggleVoice}
        onInsertTemplate={async (tmpl) => {
          const center = canvasRef.current?.getCameraCenter() ?? { x: 0, y: 0 };
          await api.insertTemplate(boardId, tmpl, center.x - 400, center.y - 250, tokenOverride, shareToken);
          showToast(`Inserted ${tmpl.replace('_', ' ')} template`);
        }}
      />

      {/* Zoom Controls (bottom-left) */}
      <div className="fixed bottom-5 left-4 z-20 flex items-center gap-1 rounded-xl border border-slate-200/90 bg-white/95 p-1 shadow-lg backdrop-blur-md">
        <button
          onClick={() => canvasRef.current?.zoomBy(1 / 1.2)}
          className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
          title="Zoom out"
          aria-label="Zoom out"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={() => canvasRef.current?.resetZoom()}
          className="min-w-12 rounded-lg px-1.5 py-1 text-center text-xs font-semibold text-slate-700 hover:bg-slate-100"
          title="Reset zoom"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          onClick={() => canvasRef.current?.zoomBy(1.2)}
          className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
          title="Zoom in"
          aria-label="Zoom in"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <div className="mx-0.5 h-4 w-px bg-slate-200" />
        <button
          onClick={() => canvasRef.current?.fitToContent()}
          className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
          title="Fit to content (Shift+F)"
          aria-label="Fit to content"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Right Collapsible Panel */}
      {activeTab && (
        <aside className="fixed bottom-20 right-3 top-18 z-20 flex w-80 max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white/95 shadow-xl shadow-slate-900/10 backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
            <div className="flex gap-1">
              {(
                [
                  { id: 'ai', label: 'AI' },
                  { id: 'comments', label: 'Comments' },
                  { id: 'history', label: 'History' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    activeTab === tab.id
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              onClick={() => setActiveTab(null)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              aria-label="Close panel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1">
            {activeTab === 'ai' && (
              <AiFacilitatorPanel
                jobs={aiJobs}
                selectedStickyCount={selectedObjects.filter((o) => o.type === 'sticky').length}
                canEdit={canEdit}
                canComment={canComment}
                onRunJob={async (type: AIJobType, prompt: string) => {
                  await api.createAiJob(boardId, type, prompt, selectedIds, tokenOverride, shareToken);
                  const r = await api.listAiJobs(boardId, tokenOverride, shareToken);
                  setAiJobs(r.jobs);
                  showToast(`Queued AI ${type} job`);
                }}
                onUndoJob={async (jobId) => {
                  await api.undoAiJob(boardId, jobId, tokenOverride, shareToken);
                  const r = await api.listAiJobs(boardId, tokenOverride, shareToken);
                  setAiJobs(r.jobs);
                  showToast('AI operation undone across all collaborators');
                }}
              />
            )}
            {activeTab === 'comments' && (
              <CommentsPanel
                comments={comments}
                members={members}
                selectedObjectId={selectedIds.length === 1 ? selectedIds[0] : null}
                canComment={canComment}
                onAddComment={async (objId, body) => {
                  await api.createComment(boardId, objId, body, tokenOverride, shareToken);
                  const r = await api.listComments(boardId, tokenOverride, shareToken);
                  setComments(r.comments);
                }}
                onReply={async (commentId, body) => {
                  await api.replyComment(boardId, commentId, body, tokenOverride, shareToken);
                  const r = await api.listComments(boardId, tokenOverride, shareToken);
                  setComments(r.comments);
                }}
                onToggleResolve={async (commentId, resolved) => {
                  await api.resolveComment(boardId, commentId, resolved, tokenOverride, shareToken);
                  const r = await api.listComments(boardId, tokenOverride, shareToken);
                  setComments(r.comments);
                }}
              />
            )}
            {activeTab === 'history' && (
              <VersionHistoryPanel
                versions={versions}
                canEdit={canEdit}
                onSaveVersion={async (label) => {
                  await api.createVersion(boardId, label, tokenOverride, shareToken);
                  const r = await api.listVersions(boardId, tokenOverride, shareToken);
                  setVersions(r.versions);
                  showToast('Version checkpoint saved');
                }}
                onRestoreVersion={async (versionId) => {
                  await api.restoreVersion(boardId, versionId, tokenOverride, shareToken);
                  const r = await api.listVersions(boardId, tokenOverride, shareToken);
                  setVersions(r.versions);
                  showToast('Version restored');
                }}
              />
            )}
          </div>
        </aside>
      )}

      {/* Share Modal */}
      {showShare && (
        <ShareModal
          boardId={boardId}
          members={members}
          shareLinks={shareLinks}
          isOwner={isOwner}
          onClose={() => setShowShare(false)}
          onAddMember={async (email, r) => {
            const res = await api.addMember(boardId, email, r, tokenOverride);
            setMembers(res.members);
            showToast(`Added ${email} as ${r}`);
          }}
          onRemoveMember={async (userId) => {
            const res = await api.removeMember(boardId, userId, tokenOverride);
            setMembers(res.members);
          }}
          onCreateLink={async (perm, label) => {
            const res = await api.createShareLink(boardId, perm, label, 24 * 30, tokenOverride);
            setShareLinks((prev) => [res.shareLink, ...prev]);
            showToast('Share link created');
          }}
          onRevokeLink={async (linkId) => {
            await api.revokeShareLink(boardId, linkId, tokenOverride);
            setShareLinks((prev) => prev.filter((l) => l.id !== linkId));
          }}
        />
      )}

      {/* Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-20 left-1/2 z-40 -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white shadow-xl"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
