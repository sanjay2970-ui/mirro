import { useEffect, useState } from 'react';
import type { User } from '@mirro/shared';
import { parseBoardHashRoute } from './api/authToken';
import { AuthPage } from './components/AuthPage';
import { BoardPage } from './components/BoardPage';
import { DashboardPage } from './components/DashboardPage';

import { api, clearStoredAuth, getStoredToken, getStoredUser } from './api/client';

interface RouteState {
  page: 'auth' | 'dashboard' | 'board';
  boardId?: string;
  tokenOverride?: string;
  shareToken?: string;
}

function parseHashRoute(): RouteState {
  const parsed = parseBoardHashRoute(
    window.location.hash || '',
    window.location.pathname || '/',
    window.location.search || '',
  );
  if (parsed.page === 'board') return parsed;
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
    setRoute({ page: 'board', boardId, tokenOverride: token || undefined, shareToken: undefined });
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
