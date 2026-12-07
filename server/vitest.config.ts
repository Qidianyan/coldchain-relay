import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    maxWorkers: 2,
    minWorkers: 1,
    testTimeout: 30000,
    hookTimeout: 15000,
    include: ['tests/**/*.test.ts']
  }
});
