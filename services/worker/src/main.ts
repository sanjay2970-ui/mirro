import {
  AiJobProcessor,
  BoardDocManager,
  MirroRepository,
  createDatabase,
  createMessageBus,
  loadConfig,
  runMigrations,
} from '@mirro/core';

async function main() {
  const config = loadConfig();
  const db = await createDatabase(config.databaseUrl);
  await runMigrations(db);
  const bus = await createMessageBus(config.redisUrl);
  const repo = new MirroRepository(db);
  const docs = new BoardDocManager(db, bus, {
    instanceId: `worker-${config.instanceId}`,
    compactEveryUpdates: config.compactEveryUpdates,
    compactIntervalMs: config.compactIntervalMs,
  });
  const processor = new AiJobProcessor(repo, docs, bus, config.ai);

  const stop = await processor.startWorker();
  console.log(
    `[Mirro Worker] listening for AI facilitator jobs (db=${db.kind}, bus=${bus.kind}, provider=${config.ai.provider})`,
  );

  // Also periodically recover any stale queued jobs in PostgreSQL
  const sweepTimer = setInterval(async () => {
    try {
      const res = await db.query<{ id: string; board_id: string }>(
        `SELECT id, board_id FROM ai_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 5`,
      );
      for (const row of res.rows) {
        await processor.processJob(row.board_id, row.id);
      }
    } catch (err) {
      console.error('[Mirro Worker] recovery sweep error:', err);
    }
  }, 5000);
  sweepTimer.unref?.();

  const shutdown = async () => {
    clearInterval(sweepTimer);
    stop();
    await docs.close();
    await bus.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[Mirro Worker] fatal startup error:', err);
  process.exit(1);
});
