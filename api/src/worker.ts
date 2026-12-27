import { bootstrap } from './bootstrap';
import { startWorker, stopWorker } from './core/jobs';
import { db } from './db/knex';
import { log } from './core/logger';

/** Standalone background worker: `npm run worker` (set WORKER_IN_PROCESS=false on the API to use this). */
bootstrap();
startWorker().catch((e) => {
  log.error('worker failed to start', { error: e?.message });
  process.exit(1);
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    stopWorker();
    await db.destroy();
    process.exit(0);
  });
}
