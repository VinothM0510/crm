import { db } from '../db/knex';
import { log } from './logger';
import { toJson, parseJson } from './util';

/**
 * Durable background job queue on a MySQL `jobs` table (the blueprint's "no Redis at first" fallback).
 * Jobs are retried with exponential backoff and parked as `dead` after max attempts so they are visible
 * and retryable from the admin UI. The queue interface is small enough to swap for BullMQ later.
 */
export type JobHandler = (payload: any, job: { id: number; attempts: number }) => Promise<void>;

const handlers = new Map<string, JobHandler>();
const recurring = new Map<string, number>(); // type -> interval seconds

export function registerHandler(type: string, handler: JobHandler) {
  handlers.set(type, handler);
}

export function registerRecurring(type: string, everySeconds: number, handler: JobHandler) {
  handlers.set(type, handler);
  recurring.set(type, everySeconds);
}

export async function enqueue(
  type: string,
  payload: Record<string, unknown> = {},
  opts: { runAt?: Date; uniqueKey?: string; maxAttempts?: number } = {},
): Promise<void> {
  try {
    await db('jobs').insert({
      type,
      payload: toJson(payload),
      unique_key: opts.uniqueKey ?? null,
      run_at: opts.runAt ?? new Date(),
      max_attempts: opts.maxAttempts ?? 5,
    });
  } catch (err: any) {
    if (err?.code === 'ER_DUP_ENTRY' && opts.uniqueKey) return; // already queued
    throw err;
  }
}

async function ensureRecurringJobs() {
  for (const [type] of recurring) {
    try {
      await db('jobs').insert({ type, unique_key: `recurring:${type}`, payload: null, run_at: new Date(), max_attempts: 1 });
    } catch (err: any) {
      if (err?.code !== 'ER_DUP_ENTRY') throw err;
    }
  }
}

async function claimNext(): Promise<any | null> {
  // Recover jobs whose worker died mid-run (locked for more than 5 minutes).
  await db('jobs')
    .where({ status: 'running' })
    .where('locked_at', '<', new Date(Date.now() - 5 * 60_000))
    .update({ status: 'pending', locked_at: null });

  const candidates = await db('jobs')
    .where({ status: 'pending' })
    .where('run_at', '<=', new Date())
    .orderBy('run_at', 'asc')
    .limit(5)
    .select('id');
  for (const c of candidates) {
    // Optimistic claim: only one worker flips pending -> running.
    const n = await db('jobs')
      .where({ id: c.id, status: 'pending' })
      .update({ status: 'running', locked_at: new Date(), attempts: db.raw('attempts + 1') });
    if (n === 1) return db('jobs').where({ id: c.id }).first();
  }
  return null;
}

async function runOne(): Promise<boolean> {
  const job = await claimNext();
  if (!job) return false;
  const handler = handlers.get(job.type);
  const every = recurring.get(job.type);
  try {
    if (!handler) throw new Error(`No handler registered for job type "${job.type}"`);
    await handler(parseJson(job.payload, {}), { id: job.id, attempts: job.attempts });
    if (every) {
      await db('jobs').where({ id: job.id }).update({
        status: 'pending', attempts: 0, locked_at: null, last_error: null,
        run_at: new Date(Date.now() + every * 1000),
      });
    } else {
      await db('jobs').where({ id: job.id }).update({ status: 'done', locked_at: null, last_error: null });
    }
  } catch (err: any) {
    const msg = String(err?.message ?? err).slice(0, 1000);
    log.error(`job ${job.id} (${job.type}) failed`, { attempt: job.attempts, error: msg });
    if (every) {
      await db('jobs').where({ id: job.id }).update({
        status: 'pending', attempts: 0, locked_at: null, last_error: msg,
        run_at: new Date(Date.now() + every * 1000),
      });
    } else if (job.attempts >= job.max_attempts) {
      await db('jobs').where({ id: job.id }).update({ status: 'dead', locked_at: null, last_error: msg });
    } else {
      const backoff = Math.min(3600, 15 * 2 ** (job.attempts - 1));
      await db('jobs').where({ id: job.id }).update({
        status: 'pending', locked_at: null, last_error: msg, run_at: new Date(Date.now() + backoff * 1000),
      });
    }
  }
  return true;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export async function startWorker(pollMs = 2000) {
  if (timer) return;
  await ensureRecurringJobs();
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // drain a bounded batch per tick
      for (let i = 0; i < 20; i++) if (!(await runOne())) break;
    } catch (err: any) {
      log.error('worker tick failed', { error: err?.message });
    } finally {
      running = false;
    }
  };
  timer = setInterval(tick, pollMs);
  log.info('background worker started');
}

export function stopWorker() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Test helper: process everything that is due right now. */
export async function drainJobs(max = 50): Promise<number> {
  let n = 0;
  while (n < max && (await runOne())) n++;
  return n;
}
