import { config } from './config';
import { createApp } from './app';
import { bootstrap } from './bootstrap';
import { startWorker, stopWorker } from './core/jobs';
import { db } from './db/knex';
import { log } from './core/logger';

bootstrap();
const app = createApp();

const server = app.listen(config.PORT, config.listenHost, () => {
  log.info(`CRM API listening on ${config.listenHost}:${config.PORT} (${config.NODE_ENV})`);
});

if (config.WORKER_IN_PROCESS) {
  startWorker().catch((e) => log.error('worker failed to start', { error: e?.message }));
}

async function shutdown(signal: string) {
  log.info(`${signal} received, shutting down`);
  stopWorker();
  server.close(async () => {
    await db.destroy();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (e: any) => log.error('unhandled rejection', { error: e?.message }));
