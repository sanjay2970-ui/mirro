import {
  AiJobProcessor,
  BoardDocManager,
  MirroRepository,
  createDatabase,
  createMessageBus,
  loadConfig,
  runMigrations,
} from '@mirro/core';
import { createApiServer } from './server.js';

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
  const ai = new AiJobProcessor(repo, docs, bus, config.ai);

  const server = await createApiServer({ config, db, bus, repo, docs, ai });

  await server.app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(
    `[Mirro API] listening on http://0.0.0.0:${config.port} (db=${db.kind}, bus=${bus.kind}, evalMode=${config.evalMode}, embeddedWS=${config.embeddedRealtime}, embeddedWorker=${config.embeddedWorker})`,
  );

  const shutdown = async () => {
    await server.close();
    await docs.close();
    await bus.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[Mirro API] fatal startup error:', err);
  process.exit(1);
});
