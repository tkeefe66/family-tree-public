// src/lib/admin/levers.ts
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { tenant } from '@/lib/db/schema'
import { revokeAllSessions } from '@/lib/auth/sessions'
import { clearRateLimit } from '@/lib/rate-limit'
import { withAudit } from '@/lib/admin/audit'

export async function setTenantStatus(
  actorId: string, tenantId: string, status: 'ACTIVE' | 'SUSPENDED',
): Promise<void> {
  await withAudit(actorId, `set-tenant-status:${status}`, tenantId, {}, async () => {
    await db.update(tenant).set({ status }).where(eq(tenant.id, tenantId))
  })
}

export async function forceSignOut(actorId: string, userId: string): Promise<void> {
  await withAudit(actorId, 'force-sign-out', null, { userId }, () => revokeAllSessions(userId))
}

export async function clearLockout(actorId: string, key: string): Promise<number> {
  return withAudit(actorId, 'clear-lockout', null, { key }, () => clearRateLimit(key))
}
