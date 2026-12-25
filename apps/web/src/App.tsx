import { useEffect, useState } from 'react';
import type { User } from '@mirro/shared';
import { api, clearStoredAuth, getStoredToken, getStoredUser } from './api/client';
import { AuthPage } from './components/AuthPage';
import { BoardPage } from './components/BoardPage';
import { DashboardPage } from './components/DashboardPage';

interface RouteState {
  page: 'auth' | 'dashboard' | 'board';
  boardId?: string;
  tokenOverride?: string | null;
  shareToken?: string | null;
}

function parseHashRoute(): RouteState {
  const hash = window.location.hash || '';
  const path = window.location.pathname || '/';

  // Support both #/board/<id>?token=... and /board/<id>?token=...
  const combined = hash.startsWith('#/') ? hash.slice(1) : path;
  const [routePath, queryString] = combined.split('?');
  const params = new URLSearchParams(queryString ?? window.location.search ?? '');

  const match = routePath.match(/^\/board(?:s)?\/([^/?#]+)/);
  if (match) {
    return {
      page: 'board',
      boardId: decodeURIComponent(match[1]),
      tokenOverride: params.get('token'),
      shareToken: params.get('shareToken'),
    };
  }
  return { page: getStoredToken() ? 'dashboard' : 'auth' };
}

export function App() {
  const [user, setUser] = useState<User | null>(() => getStoredUser());
  const [route, setRoute] = useState<RouteState>(() => parseHashRoute());

  useEffect(() => {
    const onHash = () => setRoute(parseHashRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Validate stored token once on load (unless opening an eval/share link directly)
  useEffect(() => {
    const token = getStoredToken();
    if (!token || route.tokenOverride || route.shareToken) return;
    api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => {
        clearStoredAuth();
        setUser(null);
        if (route.page !== 'board') setRoute({ page: 'auth' });
      });
  }, []);

  const navigateToBoard = (boardId: string, token?: string) => {
    const q = token ? `?token=${encodeURIComponent(token)}` : '';
    window.location.hash = `#/board/${encodeURIComponent(boardId)}${q}`;
    setRoute({ page: 'board', boardId, tokenOverride: token ?? null, shareToken: null });
  };

  const navigateToDashboard = () => {
    window.location.hash = '#/dashboard';
    setRoute({ page: user ? 'dashboard' : 'auth' });
  };

  // Evaluation boards & share links can open directly without logging in!
  if (route.page === 'board' && route.boardId) {
    return (
      <BoardPage
        boardId={route.boardId}
        tokenOverride={route.tokenOverride}
        shareToken={route.shareToken}
        onBack={navigateToDashboard}
      />
    );
  }

  if (!user || route.page === 'auth') {
    return (
      <AuthPage
        onSuccess={(u, starterBoardId) => {
          setUser(u);
          if (starterBoardId) navigateToBoard(starterBoardId);
          else navigateToDashboard();
        }}
      />
    );
  }

  return (
    <DashboardPage
      user={user}
      onOpenBoard={navigateToBoard}
      onLogout={() => {
        setUser(null);
        window.location.hash = '';
        setRoute({ page: 'auth' });
      }}
    />
  );
}
export default App;
