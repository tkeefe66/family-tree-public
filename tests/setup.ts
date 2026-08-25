import { pool } from '@/lib/db/client'
import { adminPool } from './helpers/db'

// A test killed at testTimeout mid-transaction never returns its client, which
// then sits `idle in transaction` for the life of the vitest process holding
// locks nobody will release. Postgres reaps it instead. The window is far above
// any legitimate idle gap — tests/graph-concurrency.test.ts deliberately holds
// two interleaved transactions and they resolve in milliseconds — so this kills
// abandoned sessions only, never a slow one.
const IDLE_TX_TIMEOUT = process.env.TEST_IDLE_TX_TIMEOUT ?? '60s'

// pg serializes queries per connection, so this SET runs before whatever the
// borrower issues next on the same client.
for (const p of [pool, adminPool]) {
  p.on('connect', (client) => {
    client
      .query(`SET idle_in_transaction_session_timeout = '${IDLE_TX_TIMEOUT}'`)
      .catch(() => {})
  })
}
