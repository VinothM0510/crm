import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DB_NAME: 'crm_test',
      JWT_ACCESS_SECRET: 'test-secret-test-secret-test-secret',
      WORKER_IN_PROCESS: 'false',
      EMAIL_TRANSPORT: 'console',
      TURNSTILE_SECRET: '',
      UPLOAD_DIR: './uploads-test',
    },
  },
});
