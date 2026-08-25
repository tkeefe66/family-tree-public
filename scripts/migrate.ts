import 'dotenv/config'
import * as dotenv from 'dotenv'
if (process.env.NODE_ENV === 'test') dotenv.config({ path: '.env.test', override: true })
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'
import { withDatabase } from './db-url'

async function main() {
  // Re-applied after the dotenv override above, which would otherwise restore
  // the shared familytree_test from the committed .env.test.
  const url = process.env.TEST_DB_NAME
    ? withDatabase(process.env.MIGRATIONS_DATABASE_URL!, process.env.TEST_DB_NAME)
    : process.env.MIGRATIONS_DATABASE_URL
  const pool = new Pool({ connectionString: url })
  await migrate(drizzle(pool), { migrationsFolder: './drizzle' })
  await pool.end()
  console.log('migrations applied')
}
main().catch((e) => { console.error(e); process.exit(1) })
