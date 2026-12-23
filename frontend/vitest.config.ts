import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

// Frontend unit tests (`pnpm test`, part of `make test`): pure logic and component rendering in a
// simulated DOM. Fast and offline: nothing calls the API.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}', '*.test.ts'],
      css: false,
      setupFiles: ['src/test/setup.ts'],
    },
  }),
)
