import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    environment: 'node',
    // database tests share one database, so run files one after another
    fileParallelism: false,
    testTimeout: 20000,
  },
});
