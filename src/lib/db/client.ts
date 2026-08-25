import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

// App-role pool. RLS is enforced on this connection; domain reads/writes
// must go through withTenant() in tenant.ts — never import this in app code.
export const pool = new Pool({ connectionString: process.env.DATABASE_URL })
export const db = drizzle(pool, { schema })
