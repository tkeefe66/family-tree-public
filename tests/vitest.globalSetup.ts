import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.test', override: true })
import { execSync } from 'node:child_process'
import { testDbName, withDatabase } from '../scripts/db-url'

// Point this run at a database named for this checkout, so two worktrees
// running their suites at once cannot truncate each other's fixtures. See the
// header on scripts/db-url.ts. Set here, before workers are forked, so they
// inherit it — and passed to bootstrap/migrate as TEST_DB_NAME, which .env.test
// does not define and dotenv's override therefore cannot clobber.
export default async function setup() {
  const dbName = testDbName()
  process.env.TEST_DB_NAME = dbName
  for (const key of ['DATABASE_URL', 'MIGRATIONS_DATABASE_URL'] as const) {
    const url = process.env[key]
    if (url) process.env[key] = withDatabase(url, dbName)
  }
  execSync('npm run db:bootstrap', { stdio: 'inherit', env: { ...process.env } })
  execSync('npm run db:migrate', { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test' } })
}
