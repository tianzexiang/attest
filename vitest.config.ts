import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/integration/**', 'node_modules/**'],
    environment: 'node',
    testTimeout: 30_000,
    globalSetup: ['./tests/global-setup.ts'],
  },
})
