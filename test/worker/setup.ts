import { env } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'

// Create the database tables before the tests in each file run.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
