import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    fileParallelism: false, // test files share one database
    globalSetup: './tests/globalSetup.ts',
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
