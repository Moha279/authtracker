import path from 'node:path'
import { defineConfig } from 'vitest/config'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'

const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'))

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            // wrangler.test.toml has no assets, so tests do not need `npm run build`.
            wrangler: { configPath: './wrangler.test.toml' },
            miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
          }),
        ],
        test: { name: 'worker', include: ['test/worker/**/*.test.ts'], setupFiles: ['test/worker/setup.ts'] },
      },
      {
        test: { name: 'node', environment: 'node', include: ['test/shared/**/*.test.ts', 'test/web/**/*.test.ts', 'test/server/**/*.test.ts', 'test/mcp/**/*.test.ts'] },
      },
    ],
  },
})
