import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // На Windows каждый worker может запустить ещё Git, esbuild или упаковку (#304).
    maxWorkers: process.platform === 'win32' ? Math.min(4, Math.ceil(availableParallelism() / 2)) : undefined,
  },
});
