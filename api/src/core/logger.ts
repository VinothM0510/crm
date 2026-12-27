import { config } from '../config';

type Level = 'debug' | 'info' | 'warn' | 'error';
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const min: Level = config.isTest ? 'error' : config.isProd ? 'info' : 'debug';

function emit(level: Level, msg: string, ctx?: Record<string, unknown>) {
  if (order[level] < order[min]) return;
  const line = { level, time: new Date().toISOString(), msg, ...ctx };
  const out = level === 'error' || level === 'warn' ? console.error : console.log;
  if (config.isProd) out(JSON.stringify(line));
  else out(`[${level}] ${msg}`, ctx && Object.keys(ctx).length ? ctx : '');
}

/** Structured logger. Swap the sink for pino/Sentry later without touching call sites. */
export const log = {
  debug: (msg: string, ctx?: Record<string, unknown>) => emit('debug', msg, ctx),
  info: (msg: string, ctx?: Record<string, unknown>) => emit('info', msg, ctx),
  warn: (msg: string, ctx?: Record<string, unknown>) => emit('warn', msg, ctx),
  error: (msg: string, ctx?: Record<string, unknown>) => emit('error', msg, ctx),
};
