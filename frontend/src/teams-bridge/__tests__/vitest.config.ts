import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'src/teams-bridge/__tests__/**/*.test.ts',
      'src/electron/main/__tests__/teams*.test.ts'
    ],
    environment: 'node',
    pool: 'forks'
  },
  resolve: {
    alias: {
      '@shared': resolve(__dirname, '../../shared')
    }
  }
})
