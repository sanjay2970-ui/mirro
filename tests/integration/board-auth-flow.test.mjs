import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { createBoardDoc, listObjects } from '../../packages/shared/dist/index.js';
import {
  AiJobProcessor,
  BoardDocManager,
  InMemoryMessageBus,
  MirroRepository,
  createDatabase,
  loadConfig,
  runMigrations,
} from '../../services/core/dist/index.js';
import { createApiServer } from '../../services/api/dist/index.js';
import { WS_MSG_SYNC_UPDATE } from '../../services/realtime/dist/index.js';
import {
  parseBoardHashRoute,
  resolveAuthToken,
} from '../../apps/web/src/api/authToken.ts';

async function bootServer() {
  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'regression-test-secret-for-board-auth-flow-12345',
    EVAL_MODE: 'true',
    EMBEDDED_REALTIME: 'true',
    EMBEDDED_WORKER: 'true',
    AI_PROVIDER: 'mock',
  });
  const db = await createDatabase('memory://');
  await runMigrations(db);
  const bus = new InMemoryMessageBus();
  const repo = new MirroRepository(db);
  const docs = new BoardDocManager(db, bus, {
    instanceId: 'reg-1',
    compactEveryUpdates: 50,
    compactIntervalMs: 0,
  });
  const ai = new AiJobProcessor(repo, docs, bus, config.ai);
  const server = await createApiServer({ config, db, bus, repo, docs, ai });
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const port = server.app.server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    wsBase: `ws://127.0.0.1:${port}/ws`,
    close: async () => {
      await server.close();
      await docs.close();
      await bus.close();
      await db.close();
    },
  };
}

function connectWs(boardId, wsBase, token, shareToken) {
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams({ boardId });
    if (token) params.set('token', token);
    if (shareToken) params.set('shareToken', shareToken);
    const ws = new WebSocket(`${wsBase}?${params.toString()}`);
    ws.binaryType = 'arraybuffer';
    const doc = createBoardDoc();
    let connectedMsg = null;

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const bytes = new Uint8Array(data);
        if (bytes[0] === WS_MSG_SYNC_UPDATE && bytes.byteLength > 1) {
          Y.applyUpdate(doc, bytes.subarray(1), 'remote-ws');
        }
      } else {
        const parsed = JSON.parse(data.toString());
        if (parsed.type === 'connected') {
          connectedMsg = parsed;
          resolve({ ws, doc, connectedMsg });
        }
      }
    });
    ws.on('close', (code, reason) => {
      if (!connectedMsg) reject(new Error(`WS closed before connect: ${code} ${reason.toString()}`));
    });
    ws.on('error', reject);
  });
}

test('resolveAuthToken & parseBoardHashRoute handle normal, refresh, eval, and share-link flows', () => {
  const stored = 'stored-login-jwt';
  const getStored = () => stored;

  // Normal board navigation with no explicit token (undefined OR null!) falls back to stored login token
  assert.equal(resolveAuthToken(undefined, undefined, getStored), stored);
  assert.equal(resolveAuthToken(null, null, getStored), stored);
  assert.equal(resolveAuthToken('', undefined, getStored), stored);

  // Explicit eval/URL token ALWAYS takes precedence over stored login token
  assert.equal(resolveAuthToken('eval-owner-jwt', undefined, getStored), 'eval-owner-jwt');
  assert.equal(resolveAuthToken('eval-owner-jwt', 'share-tok', getStored), 'eval-owner-jwt');

  // Share link without explicit token omits stored login token so share-link permissions apply cleanly
  assert.equal(resolveAuthToken(undefined, 'share-viewer-tok', getStored), null);
  assert.equal(resolveAuthToken(null, 'share-viewer-tok', getStored), null);

  // Route parsing never leaks null into tokenOverride/shareToken
  const normalRoute = parseBoardHashRoute('#/board/brd_123');
  assert.deepEqual(normalRoute, {
    page: 'board',
    boardId: 'brd_123',
    tokenOverride: undefined,
    shareToken: undefined,
  });

  const evalRoute = parseBoardHashRoute('#/board/brd_123?token=eval_tok');
  assert.equal(evalRoute.tokenOverride, 'eval_tok');
  assert.equal(evalRoute.shareToken, undefined);

  const shareRoute = parseBoardHashRoute('#/board/brd_123?shareToken=share_tok');
  assert.equal(shareRoute.tokenOverride, undefined);
  assert.equal(shareRoute.shareToken, 'share_tok');
});

test('Regression: open newly created board, reopen existing board, refresh page, and connect WS', async () => {
  const env = await bootServer();
  try {
    // 1. Register user (simulates storing login token in localStorage)
    const reg = await fetch(`${env.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'creator@example.com', password: 'password123', name: 'Creator' }),
    });
    assert.equal(reg.status, 201);
    const regData = await reg.json();
    let storedToken = regData.token;
    const wsId = regData.defaultWorkspace.id;

    // 2. Create a new board and open it using the exact client route + token resolution path
    const created = await fetch(`${env.baseUrl}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${storedToken}` },
      body: JSON.stringify({ workspaceId: wsId, title: 'New Board', template: 'retrospective' }),
    });
    assert.equal(created.status, 201);
    const boardId = (await created.json()).board.id;

    // Simulate navigating directly to #/board/<id> (no ?token= query param)
    const navRoute = parseBoardHashRoute(`#/board/${boardId}`);
    const navToken = resolveAuthToken(navRoute.tokenOverride, navRoute.shareToken, () => storedToken);
    assert.equal(navToken, storedToken);

    const openRes = await fetch(`${env.baseUrl}/api/boards/${boardId}`, {
      headers: { Authorization: `Bearer ${navToken}` },
    });
    assert.equal(openRes.status, 200);
    const openJson = await openRes.json();
    assert.equal(openJson.role, 'owner');

    // WebSocket connects and syncs starter template objects
    const ws1 = await connectWs(boardId, env.wsBase, navToken, navRoute.shareToken);
    assert.equal(ws1.connectedMsg.role, 'owner');
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(listObjects(ws1.doc).length > 0);
    ws1.ws.close();

    // 3. Log in again and reopen the existing board
    const login = await fetch(`${env.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'creator@example.com', password: 'password123' }),
    });
    assert.equal(login.status, 200);
    storedToken = (await login.json()).token;

    const reopenRoute = parseBoardHashRoute(`#/board/${boardId}`);
    const reopenToken = resolveAuthToken(reopenRoute.tokenOverride, reopenRoute.shareToken, () => storedToken);
    const reopenRes = await fetch(`${env.baseUrl}/api/boards/${boardId}`, {
      headers: { Authorization: `Bearer ${reopenToken}` },
    });
    assert.equal(reopenRes.status, 200);

    // 4. Simulate hard browser refresh on #/board/<id> (reads token solely from storage)
    const refreshRoute = parseBoardHashRoute(`#/board/${boardId}`, '/', '');
    const refreshToken = resolveAuthToken(refreshRoute.tokenOverride, refreshRoute.shareToken, () => storedToken);
    const refreshRes = await fetch(`${env.baseUrl}/api/boards/${boardId}`, {
      headers: { Authorization: `Bearer ${refreshToken}` },
    });
    assert.equal(refreshRes.status, 200);
    const wsRefresh = await connectWs(boardId, env.wsBase, refreshToken, refreshRoute.shareToken);
    assert.equal(wsRefresh.connectedMsg.role, 'owner');
    wsRefresh.ws.close();

    // 5. Verify share-link viewer permissions remain strictly viewer even with owner logged in
    const shareCreate = await fetch(`${env.baseUrl}/api/boards/${boardId}/share-links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${storedToken}` },
      body: JSON.stringify({ permission: 'viewer', label: 'Viewer test' }),
    });
    const shareToken = (await shareCreate.json()).shareLink.token;
    const shareRoute = parseBoardHashRoute(`#/board/${boardId}?shareToken=${shareToken}`);
    const shareAuthToken = resolveAuthToken(shareRoute.tokenOverride, shareRoute.shareToken, () => storedToken);
    assert.equal(shareAuthToken, null);

    const shareBoardRes = await fetch(`${env.baseUrl}/api/boards/${boardId}`, {
      headers: { 'X-Share-Token': shareRoute.shareToken },
    });
    assert.equal(shareBoardRes.status, 200);
    assert.equal((await shareBoardRes.json()).role, 'viewer');
    const wsShare = await connectWs(boardId, env.wsBase, shareAuthToken, shareRoute.shareToken);
    assert.equal(wsShare.connectedMsg.role, 'viewer');
    wsShare.ws.close();

    // 6. Verify explicit eval token overrides stored owner token cleanly
    const evalCreate = await fetch(`${env.baseUrl}/api/eval/session`, { method: 'POST' });
    const evalData = await evalCreate.json();
    const evalRoute = parseBoardHashRoute(
      `#/board/${evalData.board_id}?token=${evalData.viewer_token}`,
    );
    const evalAuthToken = resolveAuthToken(evalRoute.tokenOverride, evalRoute.shareToken, () => storedToken);
    assert.equal(evalAuthToken, evalData.viewer_token);
    const evalBoardRes = await fetch(`${env.baseUrl}/api/boards/${evalData.board_id}`, {
      headers: { Authorization: `Bearer ${evalAuthToken}` },
    });
    assert.equal(evalBoardRes.status, 200);
    assert.equal((await evalBoardRes.json()).role, 'viewer');
  } finally {
    await env.close();
  }
});
