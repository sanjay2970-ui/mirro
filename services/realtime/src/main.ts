import {
  BoardDocManager,
  MirroRepository,
  createDatabase,
  createMessageBus,
  loadConfig,
  runMigrations,
} from '@mirro/core';
import { createRealtimeServer } from './server.js';

async function main() {
  const config = loadConfig();
  const db = await createDatabase(config.databaseUrl);
  await runMigrations(db);
  const bus = await createMessageBus(config.redisUrl);
  const repo = new MirroRepository(db);
  const docs = new BoardDocManager(db, bus, {
    instanceId: config.instanceId,
    compactEveryUpdates: config.compactEveryUpdates,
    compactIntervalMs: config.compactIntervalMs,
  });

  const realtime = createRealtimeServer({ config, repo, docs, bus });
  const port = config.realtimePort;

  realtime.httpServer?.listen(port, '0.0.0.0', () => {
    console.log(
      `[Mirro Realtime] listening on ws://0.0.0.0:${port}/ws (db=${db.kind}, bus=${bus.kind}, instance=${config.instanceId})`,
    );
  });

  const shutdown = async () => {
    await realtime.close();
    await docs.close();
    await bus.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[Mirro Realtime] fatal startup error:', err);
  process.exit(1);
});
