import { db } from '@/lib/db/client'
import { tenant } from '@/lib/db/schema'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'

// `tenant` carries no RLS (infrastructure table), so a plain read here is
// correct and matches src/lib/admin/fleet.ts's fleetStats() precedent — one
// withTenant transaction per tenant, not a shared cross-tenant connection.
export async function sweepStuckRecordings(
  cutoffMinutes: number,
): Promise<{ tenantId: string; recordingId: string }[]> {
  const tenants = await db.select({ id: tenant.id }).from(tenant)
  const cutoff = new Date(Date.now() - cutoffMinutes * 60 * 1000)
  const swept: { tenantId: string; recordingId: string }[] = []

  for (const t of tenants) {
    await withTenant(t.id, async (tx) => {
      const stuck = await recordingRepo.listStuckSince(tx, cutoff)
      for (const r of stuck) {
        await recordingRepo.markFailed(tx, r.id, 'Processing timed out.')
        swept.push({ tenantId: t.id, recordingId: r.id })
      }
    })
  }
  return swept
}
