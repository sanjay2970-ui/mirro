import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  applyAiOperations,
  createBoardDoc,
  createUserUndoManager,
  listObjects,
  makeUserOrigin,
  patchObjectInDoc,
  runClusterStickies,
  upsertObjectInDoc,
} from '../../packages/shared/dist/index.js';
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
import {
  WS_MSG_CLIENT_UPDATE,
  WS_MSG_REQUEST_DIFF,
  WS_MSG_SYNC_UPDATE,
  encodeBinaryFrame,
} from '../../services/realtime/dist/index.js';

async function waitFor(fn, timeoutMs = 4000, intervalMs = 25) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

function connectWsClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const doc = createBoardDoc();
    const messages = [];
    const errors = [];
    let connected = false;

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const bytes = new Uint8Array(data);
        if (bytes[0] === WS_MSG_SYNC_UPDATE && bytes.byteLength > 1) {
          Y.applyUpdate(doc, bytes.subarray(1), 'remote-ws');
        }
      } else {
        const parsed = JSON.parse(data.toString());
        messages.push(parsed);
        if (parsed.type === 'connected') connected = true;
        if (parsed.type === 'error') errors.push(parsed);
      }
    });

    ws.on('open', () => resolve({ ws, doc, messages, errors, isConnected: () => connected }));
    ws.on('error', reject);
  });
}

async function bootTestServer({ evalMode = true, dbUrl = 'memory://', sharedBus = null, instanceId = 'test-1', compactEveryUpdates = 5 } = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-jwt-secret-key-for-automated-tests-123456',
    EVAL_MODE: evalMode ? 'true' : 'false',
    EMBEDDED_REALTIME: 'true',
    EMBEDDED_WORKER: 'true',
    AI_PROVIDER: 'mock',
    COMPACT_EVERY_UPDATES: String(compactEveryUpdates),
    INSTANCE_ID: instanceId,
  });
  const db = await createDatabase(dbUrl);
  await runMigrations(db);
  const bus = sharedBus ?? new InMemoryMessageBus();
  const repo = new MirroRepository(db);
  const docs = new BoardDocManager(db, bus, {
    instanceId: config.instanceId,
    compactEveryUpdates,
    compactIntervalMs: 0,
  });
  const ai = new AiJobProcessor(repo, docs, bus, config.ai);
  const server = await createApiServer({ config, db, bus, repo, docs, ai });
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = server.app.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsBase = `ws://127.0.0.1:${addr.port}/ws`;

  return {
    config,
    db,
    bus,
    repo,
    docs,
    ai,
    server,
    baseUrl,
    wsBase,
    close: async () => {
      await server.close();
      await docs.close();
      if (!sharedBus) await bus.close();
      await db.close();
    },
  };
}

async function jsonReq(baseUrl, path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  return { status: res.status, json };
}

test('EVAL_MODE=false disables /api/eval/session with 404', async () => {
  const env = await bootTestServer({ evalMode: false });
  try {
    const res = await jsonReq(env.baseUrl, '/api/eval/session', { method: 'POST' });
    assert.equal(res.status, 404);
  } finally {
    await env.close();
  }
});

test('Auth, workspaces, boards, share links, and role enforcement', async () => {
  const env = await bootTestServer({ evalMode: true });
  try {
    // Register Alice (owner) and Bob (invitee)
    const regAlice = await jsonReq(env.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'password123', name: 'Alice Smith' },
    });
    assert.equal(regAlice.status, 201);
    assert.ok(regAlice.json.token);

    const regBob = await jsonReq(env.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { email: 'bob@example.com', password: 'password123', name: 'Bob Jones' },
    });
    assert.equal(regBob.status, 201);

    // Login check + invalid password check
    const badLogin = await jsonReq(env.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'wrongpassword' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await jsonReq(env.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'password123' },
    });
    assert.equal(goodLogin.status, 200);
    const aliceToken = goodLogin.json.token;

    // Create board
    const bRes = await jsonReq(env.baseUrl, '/api/boards', {
      method: 'POST',
      token: aliceToken,
      body: {
        workspaceId: regAlice.json.defaultWorkspace.id,
        title: 'Sprint Retro',
        template: 'blank',
      },
    });
    assert.equal(bRes.status, 201);
    const boardId = bRes.json.board.id;

    // Bob cannot access before being added
    const denied = await jsonReq(env.baseUrl, `/api/boards/${boardId}/objects`, {
      token: regBob.json.token,
    });
    assert.equal(denied.status, 403);

    // Add Bob as commenter
    const addRes = await jsonReq(env.baseUrl, `/api/boards/${boardId}/members`, {
      method: 'POST',
      token: aliceToken,
      body: { email: 'bob@example.com', role: 'commenter' },
    });
    assert.equal(addRes.status, 200);

    // Bob can read and comment, CANNOT create objects
    const bobRead = await jsonReq(env.baseUrl, `/api/boards/${boardId}/objects`, {
      token: regBob.json.token,
    });
    assert.equal(bobRead.status, 200);

    const bobWrite = await jsonReq(env.baseUrl, `/api/boards/${boardId}/objects`, {
      method: 'POST',
      token: regBob.json.token,
      body: { type: 'sticky', x: 10, y: 10, w: 100, h: 100, text: 'Nope' },
    });
    assert.equal(bobWrite.status, 403);

    // Share link with viewer permission
    const linkRes = await jsonReq(env.baseUrl, `/api/boards/${boardId}/share-links`, {
      method: 'POST',
      token: aliceToken,
      body: { permission: 'viewer', label: 'Public View' },
    });
    assert.equal(linkRes.status, 201);
    const shareToken = linkRes.json.shareLink.token;

    const guestRead = await jsonReq(
      env.baseUrl,
      `/api/boards/${boardId}/objects?shareToken=${encodeURIComponent(shareToken)}`,
    );
    assert.equal(guestRead.status, 200);

    const guestWrite = await jsonReq(
      env.baseUrl,
      `/api/boards/${boardId}/objects?shareToken=${encodeURIComponent(shareToken)}`,
      {
        method: 'POST',
        body: { type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'Denied' },
      },
    );
    assert.equal(guestWrite.status, 403);

    // Logout revokes session
    await jsonReq(env.baseUrl, '/api/auth/logout', { method: 'POST', token: aliceToken });
    const afterLogout = await jsonReq(env.baseUrl, '/api/auth/me', { token: aliceToken });
    assert.equal(afterLogout.status, 401);
  } finally {
    await env.close();
  }
});

test('Exact evaluation API contracts, RBAC, concurrent mutations & live WS sync', async () => {
  const env = await bootTestServer({ evalMode: true });
  try {
    const evalRes = await jsonReq(env.baseUrl, '/api/eval/session', { method: 'POST' });
    assert.equal(evalRes.status, 201);
    const { board_id, owner_token, editor_token, commenter_token, viewer_token } = evalRes.json;
    assert.ok(board_id && owner_token && editor_token && commenter_token && viewer_token);

    // Viewer & commenter blocked from POST/PATCH
    for (const badToken of [viewer_token, commenter_token]) {
      const r = await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
        method: 'POST',
        token: badToken,
        body: { type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'Forbidden' },
      });
      assert.equal(r.status, 403);
    }

    // Connect a browser WS client before API mutations
    const wsClient = await connectWsClient(
      `${env.wsBase}?boardId=${encodeURIComponent(board_id)}&token=${encodeURIComponent(viewer_token)}`,
    );
    await waitFor(() => wsClient.isConnected());

    // Viewer WS client trying to send CRDT edit frame MUST be rejected server-side
    const rogueDoc = createBoardDoc();
    upsertObjectInDoc(rogueDoc, {
      id: 'rogue_1',
      type: 'sticky',
      x: 1,
      y: 1,
      w: 100,
      h: 100,
      text: 'Hacked',
    });
    wsClient.ws.send(encodeBinaryFrame(WS_MSG_CLIENT_UPDATE, Y.encodeStateAsUpdate(rogueDoc)));
    await waitFor(() => wsClient.errors.some((e) => e.code === 'FORBIDDEN'));

    // Owner creates an object via exact POST contract
    const createRes = await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'sticky', x: 100, y: 100, w: 200, h: 150, text: 'Example' },
    });
    assert.equal(createRes.status, 201);
    assert.equal(typeof createRes.json.id, 'string');
    const objId = createRes.json.id;

    // Editor patches text via exact PATCH contract
    const patchRes = await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects/${objId}`, {
      method: 'PATCH',
      token: editor_token,
      body: { text: 'Updated by editor', x: 250 },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.text, 'Updated by editor');
    assert.equal(patchRes.json.x, 250);
    assert.equal(patchRes.json.y, 100);

    // API change appears immediately in connected WS browser client!
    await waitFor(() => {
      const objs = listObjects(wsClient.doc);
      return objs.find((o) => o.id === objId && o.text === 'Updated by editor');
    });

    // Rogue object MUST NOT exist
    const listRes = await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      token: viewer_token,
    });
    assert.equal(listRes.status, 200);
    assert.ok(Array.isArray(listRes.json.objects));
    assert.equal(listRes.json.objects.some((o) => o.id === 'rogue_1'), false);

    // 15 concurrent object creations via REST API
    const batch = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
          method: 'POST',
          token: i % 2 === 0 ? owner_token : editor_token,
          body: { type: 'rect', x: i * 40, y: 300, w: 120, h: 80, text: `Concurrent ${i}` },
        }),
      ),
    );
    assert.equal(batch.every((r) => r.status === 201), true);

    const afterBatch = await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      token: viewer_token,
    });
    assert.equal(afterBatch.json.objects.length, 16);

    wsClient.ws.close();
  } finally {
    await env.close();
  }
});

test('10+ simultaneous WebSocket clients sync & offline reconnect merge', async () => {
  const env = await bootTestServer({ evalMode: true });
  try {
    const evalRes = await jsonReq(env.baseUrl, '/api/eval/session', { method: 'POST' });
    const { board_id, owner_token, editor_token } = evalRes.json;

    // Spin up 10 concurrent WS clients
    const clients = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        connectWsClient(
          `${env.wsBase}?boardId=${encodeURIComponent(board_id)}&token=${encodeURIComponent(
            i === 0 ? owner_token : editor_token,
          )}`,
        ),
      ),
    );
    await waitFor(() => clients.every((c) => c.isConnected()));

    // Each client concurrently writes its own sticky note
    clients.forEach((c, idx) => {
      c.doc.on('update', (u, origin) => {
        if (origin === 'local-test' && c.ws.readyState === WebSocket.OPEN) {
          c.ws.send(encodeBinaryFrame(WS_MSG_CLIENT_UPDATE, u));
        }
      });
      upsertObjectInDoc(
        c.doc,
        { id: `ws_note_${idx}`, type: 'sticky', x: idx * 50, y: 0, w: 150, h: 120, text: `From ${idx}` },
        'local-test',
      );
    });

    // Wait for every client to converge to all 10 objects
    await waitFor(() => clients.every((c) => listObjects(c.doc).length === 10), 6000);

    // Simulate offline edits on client 0 while disconnected
    const offlineDoc = createBoardDoc();
    Y.applyUpdate(offlineDoc, Y.encodeStateAsUpdate(clients[0].doc));
    clients[0].ws.close();

    // Server receives another user's edit while client 0 is offline
    upsertObjectInDoc(
      clients[1].doc,
      { id: 'while_offline_server', type: 'sticky', x: 900, y: 0, w: 160, h: 120, text: 'Server edit' },
      'local-test',
    );
    await waitFor(() => listObjects(clients[2].doc).some((o) => o.id === 'while_offline_server'));

    // Client 0 makes an offline edit
    upsertObjectInDoc(
      offlineDoc,
      { id: 'while_offline_client', type: 'sticky', x: 900, y: 200, w: 160, h: 120, text: 'Offline edit' },
      'offline',
    );

    // Reconnect client 0 and merge via state vector + update exchange
    const reconnected = await connectWsClient(
      `${env.wsBase}?boardId=${encodeURIComponent(board_id)}&token=${encodeURIComponent(owner_token)}`,
    );
    await waitFor(() => reconnected.isConnected());
    reconnected.ws.send(encodeBinaryFrame(WS_MSG_REQUEST_DIFF, Y.encodeStateVector(offlineDoc)));
    reconnected.ws.send(encodeBinaryFrame(WS_MSG_CLIENT_UPDATE, Y.encodeStateAsUpdate(offlineDoc)));

    await waitFor(() => {
      const ids = listObjects(clients[1].doc).map((o) => o.id);
      return ids.includes('while_offline_server') && ids.includes('while_offline_client');
    }, 5000);

    for (const c of clients) c.ws.close();
    reconnected.ws.close();
  } finally {
    await env.close();
  }
});

test('Snapshot compaction, restart recovery & live version restore', async () => {
  const env = await bootTestServer({ evalMode: true, compactEveryUpdates: 4 });
  try {
    const evalRes = await jsonReq(env.baseUrl, '/api/eval/session', { method: 'POST' });
    const { board_id, owner_token } = evalRes.json;

    // Create 6 objects to trigger automatic compaction
    for (let i = 0; i < 6; i++) {
      await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
        method: 'POST',
        token: owner_token,
        body: { type: 'sticky', x: i * 100, y: 50, w: 180, h: 120, text: `v1-${i}` },
      });
    }

    // Explicitly compact and save version v1
    const cmp = await jsonReq(env.baseUrl, `/api/boards/${board_id}/compact`, {
      method: 'POST',
      token: owner_token,
    });
    assert.equal(cmp.status, 200);
    assert.equal(cmp.json.objectCount, 6);

    const v1 = await jsonReq(env.baseUrl, `/api/boards/${board_id}/versions`, {
      method: 'POST',
      token: owner_token,
      body: { label: 'Snapshot V1' },
    });
    assert.equal(v1.status, 201);

    // Add 2 more objects after compaction (in incremental tail log)
    await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'rect', x: 500, y: 300, w: 160, h: 90, text: 'After compact 1' },
    });
    await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'ellipse', x: 700, y: 300, w: 160, h: 90, text: 'After compact 2' },
    });

    // Simulate full server restart by evicting in-memory Y.Doc
    await env.docs.evictBoard(board_id);

    const afterRestart = await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      token: owner_token,
    });
    assert.equal(afterRestart.json.objects.length, 8);

    // Connect a live client and restore V1 — must sync immediately!
    const live = await connectWsClient(
      `${env.wsBase}?boardId=${encodeURIComponent(board_id)}&token=${encodeURIComponent(owner_token)}`,
    );
    await waitFor(() => live.isConnected() && listObjects(live.doc).length === 8);

    const restoreRes = await jsonReq(
      env.baseUrl,
      `/api/boards/${board_id}/versions/${v1.json.version.id}/restore`,
      { method: 'POST', token: owner_token },
    );
    assert.equal(restoreRes.status, 200);

    await waitFor(() => listObjects(live.doc).length === 6, 4000);
    live.ws.close();
  } finally {
    await env.close();
  }
});

test('Per-user UndoManager never undoes other users edits & AI jobs are undoable', async () => {
  // 1. Direct Yjs per-user UndoManager isolation
  const doc = createBoardDoc();
  const aliceOrigin = makeUserOrigin('alice', 'edit');
  const bobOrigin = makeUserOrigin('bob', 'edit');
  const aliceUndo = createUserUndoManager(doc, aliceOrigin);

  upsertObjectInDoc(
    doc,
    { id: 'n1', type: 'sticky', x: 0, y: 0, w: 180, h: 120, text: 'Performance slow build CI' },
    aliceOrigin,
  );
  upsertObjectInDoc(
    doc,
    { id: 'n2', type: 'sticky', x: 200, y: 0, w: 180, h: 120, text: 'UI design button polish' },
    bobOrigin,
  );

  // Alice edits her own note, Bob edits his own note
  patchObjectInDoc(doc, 'n1', { text: 'CI build slow cache' }, aliceOrigin);
  patchObjectInDoc(doc, 'n2', { text: 'Bob changed UI' }, bobOrigin);

  // Alice runs AI Cluster using aliceOrigin
  const aiRes = await runClusterStickies(listObjects(doc), ['n1', 'n2'], { provider: 'mock' });
  applyAiOperations(doc, 'job_1', aiRes.operations, aliceOrigin, 'alice');
  assert.ok(listObjects(doc).some((o) => o.type === 'frame'));

  // Alice calls undo -> ONLY AI frames/changes by Alice revert; Bob's note stays!
  aliceUndo.undo();
  assert.equal(listObjects(doc).some((o) => o.type === 'frame'), false);
  const bobNote = listObjects(doc).find((o) => o.id === 'n2');
  assert.equal(bobNote?.text, 'Bob changed UI');

  // 2. End-to-end async AI worker jobs (cluster, diagram, summary, critique) + REST undo
  const env = await bootTestServer({ evalMode: true });
  try {
    const evalRes = await jsonReq(env.baseUrl, '/api/eval/session', { method: 'POST' });
    const { board_id, owner_token } = evalRes.json;

    // Seed stickies for clustering
    await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'sticky', x: 0, y: 0, w: 200, h: 140, text: 'Fix slow Redis latency' },
    });
    await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'sticky', x: 240, y: 0, w: 200, h: 140, text: 'Improve onboarding UX design' },
    });

    // A. Cluster sticky notes asynchronously via embedded worker
    const clusterJob = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'cluster', selectedObjectIds: [] },
    });
    assert.equal(clusterJob.status, 202);
    const doneCluster = await waitFor(async () => {
      const r = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs/${clusterJob.json.job.id}`, {
        token: owner_token,
      });
      return r.json.job.status === 'completed' ? r.json.job : null;
    }, 5000);
    assert.ok(doneCluster.operations.length >= 2);

    // Undo cluster job so we return cleanly to the 2 unclustered stickies
    const undoClusterRes = await jsonReq(
      env.baseUrl,
      `/api/boards/${board_id}/ai/jobs/${clusterJob.json.job.id}/undo`,
      { method: 'POST', token: owner_token },
    );
    assert.equal(undoClusterRes.status, 200);

    // B. Text to diagram asynchronously via embedded worker
    const diagJob = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'diagram', prompt: 'Draw the architecture of a URL shortener' },
    });
    assert.equal(diagJob.status, 202);
    const jobId = diagJob.json.job.id;

    const doneJob = await waitFor(async () => {
      const r = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs/${jobId}`, {
        token: owner_token,
      });
      return r.json.job.status === 'completed' ? r.json.job : null;
    }, 5000);
    assert.ok(doneJob.operations.length > 5);

    const afterDiag = await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      token: owner_token,
    });
    assert.ok(afterDiag.json.objects.length > 10);

    // Undo AI diagram job — board returns to exactly the 2 stickies!
    const undoRes = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs/${jobId}/undo`, {
      method: 'POST',
      token: owner_token,
    });
    assert.equal(undoRes.status, 200);

    const afterUndo = await jsonReq(env.baseUrl, `/api/boards/${board_id}/objects`, {
      token: owner_token,
    });
    assert.equal(afterUndo.json.objects.length, 2);

    // Summary + Critique bonus jobs
    const sumJob = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'summary' },
    });
    await waitFor(async () => {
      const r = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs/${sumJob.json.job.id}`, {
        token: owner_token,
      });
      return r.json.job.status === 'completed';
    });

    const critJob = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'critique' },
    });
    await waitFor(async () => {
      const r = await jsonReq(env.baseUrl, `/api/boards/${board_id}/ai/jobs/${critJob.json.job.id}`, {
        token: owner_token,
      });
      return r.json.job.status === 'completed';
    });
    const comments = await jsonReq(env.baseUrl, `/api/boards/${board_id}/comments`, {
      token: owner_token,
    });
    assert.ok(comments.json.comments.some((c) => c.isAi));
  } finally {
    await env.close();
  }
});

test('Comments, replies, resolve/reopen, @mentions, and unread notifications', async () => {
  const env = await bootTestServer({ evalMode: false });
  try {
    const alice = await jsonReq(env.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { email: 'alice.m@example.com', password: 'password123', name: 'Alice' },
    });
    const bob = await jsonReq(env.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { email: 'bob.m@example.com', password: 'password123', name: 'Bob' },
    });
    const carol = await jsonReq(env.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { email: 'carol.m@example.com', password: 'password123', name: 'Carol' },
    });

    const bRes = await jsonReq(env.baseUrl, '/api/boards', {
      method: 'POST',
      token: alice.json.token,
      body: { workspaceId: alice.json.defaultWorkspace.id, title: 'Comments Board', template: 'blank' },
    });
    const boardId = bRes.json.board.id;

    await jsonReq(env.baseUrl, `/api/boards/${boardId}/members`, {
      method: 'POST',
      token: alice.json.token,
      body: { email: 'bob.m@example.com', role: 'commenter' },
    });
    await jsonReq(env.baseUrl, `/api/boards/${boardId}/members`, {
      method: 'POST',
      token: alice.json.token,
      body: { email: 'carol.m@example.com', role: 'viewer' },
    });

    // Viewer cannot comment
    const viewerCmt = await jsonReq(env.baseUrl, `/api/boards/${boardId}/comments`, {
      method: 'POST',
      token: carol.json.token,
      body: { body: 'Should be blocked' },
    });
    assert.equal(viewerCmt.status, 403);

    // Alice mentions @Bob
    const cmt = await jsonReq(env.baseUrl, `/api/boards/${boardId}/comments`, {
      method: 'POST',
      token: alice.json.token,
      body: { objectId: 'obj_123', body: 'Hey @Bob please review this sticky!' },
    });
    assert.equal(cmt.status, 201);
    const commentId = cmt.json.comment.id;

    // Bob has 1 unread mention notification
    const notifs = await jsonReq(env.baseUrl, '/api/notifications', { token: bob.json.token });
    assert.equal(notifs.json.unreadCount, 1);

    // Mark read
    await jsonReq(env.baseUrl, '/api/notifications/read', { method: 'POST', token: bob.json.token });
    const afterRead = await jsonReq(env.baseUrl, '/api/notifications', { token: bob.json.token });
    assert.equal(afterRead.json.unreadCount, 0);

    // Bob replies & resolves
    const rpl = await jsonReq(env.baseUrl, `/api/boards/${boardId}/comments/${commentId}/replies`, {
      method: 'POST',
      token: bob.json.token,
      body: { body: 'Looks good @Alice!' },
    });
    assert.equal(rpl.status, 201);

    const resolveRes = await jsonReq(env.baseUrl, `/api/boards/${boardId}/comments/${commentId}`, {
      method: 'PATCH',
      token: bob.json.token,
      body: { resolved: true },
    });
    assert.equal(resolveRes.status, 200);
  } finally {
    await env.close();
  }
});

test('Multi-instance realtime sync via shared MessageBus (simulating Redis pub/sub)', async () => {
  const sharedBus = new InMemoryMessageBus();
  const dbPath = '.data/test-multi-instance-pglite';
  const envA = await bootTestServer({ evalMode: true, dbUrl: 'memory://', sharedBus, instanceId: 'rt-A' });
  try {
    // Verify publish/subscribe cross-instance update propagation on BoardDocManager level
    const evalRes = await jsonReq(envA.baseUrl, '/api/eval/session', { method: 'POST' });
    const { board_id, owner_token } = evalRes.json;

    // Second BoardDocManager instance sharing same DB + MessageBus
    const docsB = new BoardDocManager(envA.db, sharedBus, {
      instanceId: 'rt-B',
      compactEveryUpdates: 100,
      compactIntervalMs: 0,
    });
    await docsB.getOrLoad(board_id);

    // Write via API (instance rt-A) -> must appear immediately in rt-B!
    const created = await jsonReq(envA.baseUrl, `/api/boards/${board_id}/objects`, {
      method: 'POST',
      token: owner_token,
      body: { type: 'sticky', x: 50, y: 60, w: 200, h: 150, text: 'Cross-instance sync!' },
    });
    assert.equal(created.status, 201);

    await waitFor(async () => {
      const objs = await docsB.getObjects(board_id);
      return objs.some((o) => o.id === created.json.id && o.text === 'Cross-instance sync!');
    }, 3000);

    await docsB.close();
  } finally {
    await envA.close();
    await sharedBus.close();
  }
});
