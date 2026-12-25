import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createBoardDoc, listObjects, upsertObjectInDoc } from '../../packages/shared/dist/index.js';
import {
  BoardDocManager,
  InMemoryMessageBus,
  MirroRepository,
  createDatabase,
  runMigrations,
} from '../../services/core/dist/index.js';

const OBJECT_COUNT = 2000;

async function main() {
  console.log(`\n=== Mirro Performance Benchmark (${OBJECT_COUNT} objects) ===`);

  // 1. Build a realistic 2,000-object Yjs board
  const tBuildStart = performance.now();
  const seedDoc = createBoardDoc();
  seedDoc.transact(() => {
    for (let i = 0; i < OBJECT_COUNT; i++) {
      const col = i % 50;
      const row = Math.floor(i / 50);
      const types = ['sticky', 'rect', 'ellipse', 'text', 'frame'];
      const type = types[i % types.length];
      upsertObjectInDoc(
        seedDoc,
        {
          id: `perf_${i}`,
          type,
          x: col * 240,
          y: row * 190,
          w: type === 'frame' ? 220 : 200,
          h: type === 'text' ? 40 : 140,
          text: `Perf object #${i} — ${type} content for benchmarking viewport culling and CRDT hydration`,
        },
        'perf-seed',
      );
    }
  }, 'perf-seed');
  const buildMs = performance.now() - tBuildStart;

  const encoded = Y.encodeStateAsUpdate(seedDoc);
  const encodeKb = (encoded.byteLength / 1024).toFixed(1);

  // 2. Measure DB snapshot persistence + cold load time
  const db = await createDatabase('memory://');
  await runMigrations(db);
  const bus = new InMemoryMessageBus();
  const repo = new MirroRepository(db);
  const docs = new BoardDocManager(db, bus, { instanceId: 'perf', compactEveryUpdates: 9999, compactIntervalMs: 0 });

  const user = await repo.createUser('perf@mirro.local', 'Perf User', 'scrypt$00$00');
  const ws = await repo.createWorkspace(user.id, 'Perf WS');
  const board = await repo.createBoard({ workspaceId: ws.id, title: 'Perf 2k', createdBy: user.id });

  // Persist initial binary snapshot
  await db.query(
    `INSERT INTO board_snapshots (board_id, snapshot, last_seq, object_count) VALUES ($1, $2, 0, $3)`,
    [board.id, encoded, OBJECT_COUNT],
  );

  // Cold hydrate + list 2,000 objects
  const tLoadStart = performance.now();
  const loadedObjects = await docs.getObjects(board.id);
  const loadMs = performance.now() - tLoadStart;

  assert.equal(loadedObjects.length, OBJECT_COUNT);

  // 3. Measure viewport culling simulation (visible 1440x900 screen over 12000x7600 world)
  const view = { x: 2000, y: 1500, w: 1440, h: 900 };
  const tCullStart = performance.now();
  let visibleCount = 0;
  for (let pass = 0; pass < 60; pass++) {
    visibleCount = 0;
    for (let i = 0; i < loadedObjects.length; i++) {
      const o = loadedObjects[i];
      if (o.x <= view.x + view.w && o.x + o.w >= view.x && o.y <= view.y + view.h && o.y + o.h >= view.y) {
        visibleCount++;
      }
    }
  }
  const cull60FramesMs = performance.now() - tCullStart;

  // 4. Measure client decode time
  const tDecodeStart = performance.now();
  const clientDoc = createBoardDoc();
  Y.applyUpdate(clientDoc, encoded, 'ws');
  const clientObjs = listObjects(clientDoc);
  const decodeMs = performance.now() - tDecodeStart;
  assert.equal(clientObjs.length, OBJECT_COUNT);

  console.log(`Build 2,000 Yjs objects:         ${buildMs.toFixed(1)} ms`);
  console.log(`Encoded binary snapshot size:    ${encodeKb} KB`);
  console.log(`Server cold DB load + list:      ${loadMs.toFixed(1)} ms (target < 2000 ms)`);
  console.log(`Client decode + list:            ${decodeMs.toFixed(1)} ms`);
  console.log(`60-frame viewport culling pass:  ${cull60FramesMs.toFixed(2)} ms (${visibleCount} visible/frame)`);

  assert.ok(loadMs < 2000, `Expected cold load < 2000ms, got ${loadMs.toFixed(1)}ms`);
  assert.ok(decodeMs < 2000, `Expected client decode < 2000ms, got ${decodeMs.toFixed(1)}ms`);

  console.log('PASS: Board loaded well under 2,000 ms target.\n');

  await docs.close();
  await bus.close();
  await db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
