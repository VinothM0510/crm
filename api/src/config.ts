import 'dotenv/config';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  /** Which network address to listen on. 127.0.0.1 = this computer only (safe default); a live server behind a proxy sets 0.0.0.0 */
  HOST: z.string().default(''),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  APP_URL: z.string().default('http://localhost:3000'),
  /** Public base URL of THIS API (used for unsubscribe links in marketing emails) */
  PUBLIC_API_URL: z.string().default('http://localhost:4000'),

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().default(3306),
  DB_USER: z.string().default('root'),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().default('crm'),

  JWT_ACCESS_SECRET: z.string().min(16, 'JWT_ACCESS_SECRET must be at least 16 chars'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(14),
  COOKIE_SECURE: bool,
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('strict'),

  TURNSTILE_SECRET: z.string().default(''),
  INTAKE_RATE_LIMIT_PER_MIN: z.coerce.number().default(30),
  INTAKE_RATE_LIMIT_PER_EMAIL_HOUR: z.coerce.number().default(5),

  EMAIL_TRANSPORT: z.enum(['console', 'smtp']).default('console'),
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  /** AI agent: put the key in api/.env only. Empty = the AI agent is switched off. */
  ANTHROPIC_API_KEY: z.string().default(''),
  AGENT_MODEL: z.string().default('claude-opus-5-5'),
  /** The agent can also run on Google Gemini. With both keys set, Claude is used unless AI_PROVIDER=gemini. */
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  AI_PROVIDER: z.enum(['', 'anthropic', 'gemini']).default(''),
  EMAIL_FROM: z.string().default('Website CRM <no-reply@example.com>'),

  WORKER_IN_PROCESS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  UPLOAD_DIR: z.string().default('./uploads'),
  /** Where database backups are saved (a "Backups" folder next to the api and web folders) */
  BACKUP_DIR: z.string().default('../Backups'),
  /** Full path of mysqldump. Empty = look in XAMPP, then on the PATH. */
  MYSQLDUMP_PATH: z.string().default(''),
  MAX_UPLOAD_MB: z.coerce.number().default(10),

  SEED_ADMIN_EMAIL: z.string().default('admin@example.com'),
  SEED_ADMIN_PASSWORD: z.string().default('Admin@12345'),
  SEED_ADMIN_NAME: z.string().default('Super Admin'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

// A live (production) server must not run with weak or default secrets.
if (parsed.data.NODE_ENV === 'production') {
  const problems: string[] = [];
  if (parsed.data.JWT_ACCESS_SECRET.length < 32 || /change|secret|example|test/i.test(parsed.data.JWT_ACCESS_SECRET)) problems.push('JWT_ACCESS_SECRET must be a long random value (32+ characters)');
  if (!parsed.data.COOKIE_SECURE) problems.push('COOKIE_SECURE must be true (HTTPS only cookies)');
  if (parsed.data.SEED_ADMIN_PASSWORD === 'Admin@12345') problems.push('SEED_ADMIN_PASSWORD must not be the default');
  if (!parsed.data.DB_PASSWORD) problems.push('DB_PASSWORD must not be empty');
  if (/localhost|127\.0\.0\.1/.test(parsed.data.CORS_ORIGINS)) problems.push('CORS_ORIGINS must list only your real website address');
  if (problems.length) {
    // eslint-disable-next-line no-console
    console.error('Unsafe production configuration:\n - ' + problems.join('\n - '));
    process.exit(1);
  }
}

export const config = {
  ...parsed.data,
  /** listen address: this computer only unless told otherwise (a live server sets HOST=0.0.0.0) */
  listenHost: parsed.data.HOST || (parsed.data.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
  // while developing, 127.0.0.1 is the same computer as localhost, so both spellings are accepted
  corsOrigins: ((list) => (parsed.data.NODE_ENV === 'production' ? list : [...new Set([...list, ...list.map((o) => o.replace('//localhost', '//127.0.0.1'))])]))(parsed.data.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)),
  isProd: parsed.data.NODE_ENV === 'production',
  isTest: parsed.data.NODE_ENV === 'test',
};
