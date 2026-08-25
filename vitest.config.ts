import { defineConfig } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/vitest.globalSetup.ts'],
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false, // tests share one DB; serial keeps truncation sane
    testTimeout: 30_000,
  },
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
})
