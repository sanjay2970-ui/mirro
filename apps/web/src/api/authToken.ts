export const TOKEN_STORAGE_KEY = 'mirro_auth_token';

export function resolveAuthToken(
  tokenOverride: string | null | undefined,
  shareToken: string | null | undefined,
  getStored: () => string | null,
): string | null {
  if (tokenOverride && tokenOverride.trim()) return tokenOverride.trim();
  if (shareToken && shareToken.trim()) return null;
  return getStored();
}

export function parseBoardHashRoute(
  hash: string,
  pathname = '/',
  search = '',
): {
  page: 'auth' | 'dashboard' | 'board';
  boardId?: string;
  tokenOverride?: string;
  shareToken?: string;
} {
  const combined = hash.startsWith('#/') ? hash.slice(1) : pathname;
  const [routePath, queryString] = combined.split('?');
  const params = new URLSearchParams(queryString ?? search ?? '');
  const match = routePath.match(/^\/board(?:s)?\/([^/?#]+)/);
  if (match) {
    return {
      page: 'board',
      boardId: decodeURIComponent(match[1]),
      tokenOverride: params.get('token') ?? undefined,
      shareToken: params.get('shareToken') ?? undefined,
    };
  }
  return { page: 'auth' };
}
