import 'dotenv/config'
// Throwaway: mint a dev session for the headless viewport QA run.
//
// Two traps this avoids, both of which produce a page that looks like an auth
// bug and is not one:
//  - Picking the first app_user row lands on /app's "not part of a family tree
//    yet" empty state. The session is fine; the user just has no membership.
//  - Reading `person` on the app pool returns nothing at all: RLS is enforced
//    there, so the row is invisible until a tenant is set. The tenant has to be
//    found from the membership side and the person checked inside withTenant.
import { eq } from 'drizzle-orm'
import { db } from '../src/lib/db/client'
import { membership, person } from '../src/lib/db/schema'
import { withTenant } from '../src/lib/db/tenant'
import { createSession } from '../src/lib/auth/sessions'

async function main() {
  const personId = process.argv[2]
  if (!personId) throw new Error('usage: qa-session.ts <personId>')

  const rows = await db.select().from(membership)
  for (const m of rows) {
    const found = await withTenant(m.tenantId, async (tx) => {
      const [p] = await tx.select().from(person).where(eq(person.id, personId))
      return p ?? null
    })
    if (found) {
      const { token } = await createSession(m.userId)
      console.log(JSON.stringify({ token, userId: m.userId, tenantId: m.tenantId }))
      return
    }
  }
  throw new Error(`no membership grants access to person ${personId} (${rows.length} checked)`)
}
main().then(() => process.exit(0)).catch((e) => { console.error(String(e)); process.exit(1) })
