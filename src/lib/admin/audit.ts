// src/lib/admin/audit.ts
//
// Every admin read or write goes through this. The audit row is written
// FIRST, on its own statement, before fn() runs — a failed log write blocks
// the operation instead of letting it happen unlogged. This is the whole
// enforcement mechanism for this slice: every function in src/lib/admin/
// that touches tenant data wraps its body here, and nothing outside
// src/lib/admin/ reads tenant data on the admin's behalf (import-boundary
// test enforces the second half of that).
import { desc } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { adminAudit } from '@/lib/db/schema'

export async function withAudit<T>(
  actorId: string, action: string, targetTenantId: string | null,
  detail: unknown, fn: () => Promise<T>,
): Promise<T> {
  await db.insert(adminAudit).values({ actorId, action, targetTenantId, detail })
  return fn()
}

export type AuditEntry = {
  id: string; actorId: string; action: string
  targetTenantId: string | null; detail: unknown; at: Date
}

export async function recentAuditEntries(limit = 100): Promise<AuditEntry[]> {
  return db.select().from(adminAudit).orderBy(desc(adminAudit.at)).limit(limit)
}
