// src/lib/admin/fleet.ts
import { asc, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { tenant, person, familyUnion, appUser, membership } from '@/lib/db/schema'
import { withTenant } from '@/lib/db/tenant'
import { tenantMembers, type TenantMember, type Membership } from '@/lib/auth/current'
import { withAudit } from '@/lib/admin/audit'
import { takedownRepo } from '@/lib/db/repos'
import { MASKED_DISPLAY_NAME } from '@/lib/domain/masked-name'

export type TenantStat = {
  id: string; slug: string; name: string
  status: 'ACTIVE' | 'SUSPENDED'; legacyOpenInvites: boolean; createdAt: Date
  memberCount: number; people: number; unions: number
}

export async function fleetStats(actorId: string): Promise<TenantStat[]> {
  return withAudit(actorId, 'list-tenants', null, {}, async () => {
    const tenants = await db.select({
      id: tenant.id, slug: tenant.slug, name: tenant.name,
      status: tenant.status, legacyOpenInvites: tenant.legacyOpenInvites, createdAt: tenant.createdAt,
    }).from(tenant).orderBy(asc(tenant.createdAt))

    // One grouped query across every tenant, not one count per tenant —
    // membership carries no RLS (it's an infra table), so there's no reason
    // to pay a round trip per row the way person/familyUnion's RLS-scoped
    // counts below have to.
    const memberCounts = await db
      .select({ tenantId: membership.tenantId, count: sql<number>`count(*)::int` })
      .from(membership).groupBy(membership.tenantId)
    const memberCountByTenant = new Map(memberCounts.map((m) => [m.tenantId, m.count]))

    return Promise.all(tenants.map(async (t) => {
      const counts = await withTenant(t.id, async (tx) => {
        const [{ people }] = await tx.select({ people: sql<number>`count(*)::int` }).from(person)
        const [{ unions }] = await tx.select({ unions: sql<number>`count(*)::int` }).from(familyUnion)
        return { people, unions }
      })
      return { ...t, ...counts, memberCount: memberCountByTenant.get(t.id) ?? 0 }
    }))
  })
}

export type TenantDetail = {
  tenant: { id: string; slug: string; name: string; status: 'ACTIVE' | 'SUSPENDED'; legacyOpenInvites: boolean }
  members: TenantMember[]
}

export async function tenantDetail(actorId: string, tenantId: string): Promise<TenantDetail | null> {
  // admin_audit.target_tenant_id carries a real FK to tenant.id (nullable
  // only for fleet-wide actions with no single target, per its schema
  // comment), so it can't record a tenantId that doesn't exist — we always
  // pass null here rather than look the tenant up before withAudit runs.
  // withAudit's own contract is that the audit row is written FIRST, before
  // any read; looking the tenant up first to conditionally pass its id would
  // invert that. The requested id is still preserved in `detail: { tenantId }`
  // either way, so the audit trail records what was asked for on a hit or a
  // miss — we just don't get it as the FK-checked target column on a hit.
  return withAudit(actorId, 'view-tenant', null, { tenantId }, async () => {
    const [row] = await db.select({
      id: tenant.id, slug: tenant.slug, name: tenant.name,
      status: tenant.status, legacyOpenInvites: tenant.legacyOpenInvites,
    }).from(tenant).where(eq(tenant.id, tenantId))
    if (!row) return null
    const members = await tenantMembers(tenantId)
    return { tenant: row, members }
  })
}

export type UserDetail = {
  user: { id: string; email: string; displayName: string; platformAdmin: boolean }
  memberships: Membership[]
}

export async function userDetail(actorId: string, userId: string): Promise<UserDetail | null> {
  return withAudit(actorId, 'view-user', null, { userId }, async () => {
    const [row] = await db.select({
      id: appUser.id, email: appUser.email, displayName: appUser.displayName,
      platformAdmin: appUser.platformAdmin,
    }).from(appUser).where(eq(appUser.id, userId))
    if (!row) return null
    // Deliberately NOT src/lib/auth/current.ts's membershipsFor: that function
    // excludes SUSPENDED tenants (a member of one should see exactly what a
    // non-member sees), but an operator investigating a suspended tenant needs
    // to see who's in it, so this admin-only view queries every membership row
    // directly, unfiltered by tenant status.
    const memberships = await db
      .select({
        tenantId: membership.tenantId,
        tenantName: tenant.name,
        slug: tenant.slug,
        role: membership.role,
        linkedPersonId: membership.linkedPersonId,
      })
      .from(membership)
      .innerJoin(tenant, eq(membership.tenantId, tenant.id))
      .where(eq(membership.userId, userId))
      .orderBy(asc(membership.joinedAt))

    // Same mask tenantMembers() applies, extended across every tenant this
    // user belongs to: a takedown is a per-tenant curator decision (takedownRepo
    // requires a tenant-scoped tx), so it's checked once per membership rather
    // than assumed global. An operator viewing this account must see exactly
    // what the takedown was built to hide from everyone else, not more.
    const takenDownTenantIds = new Set(
      (await Promise.all(memberships.map(async (m) => {
        const taken = await withTenant(m.tenantId, (tx) => takedownRepo.liveForUsers(tx, [userId]))
        return taken.has(userId) ? m.tenantId : null
      }))).filter((id): id is string => id !== null),
    )
    const maskedAnywhere = takenDownTenantIds.size > 0

    return {
      user: { ...row, displayName: maskedAnywhere ? MASKED_DISPLAY_NAME : row.displayName },
      memberships: memberships.map((m) => ({
        ...m,
        linkedPersonId: takenDownTenantIds.has(m.tenantId) ? null : m.linkedPersonId,
      })),
    }
  })
}

export type UserSummary = {
  id: string; email: string; displayName: string
  platformAdmin: boolean; emailVerified: boolean; createdAt: Date
  tenantNames: string[]
}

export async function userList(actorId: string): Promise<UserSummary[]> {
  return withAudit(actorId, 'list-users', null, {}, async () => {
    const users = await db.select({
      id: appUser.id, email: appUser.email, displayName: appUser.displayName,
      platformAdmin: appUser.platformAdmin, emailVerifiedAt: appUser.emailVerifiedAt,
      createdAt: appUser.createdAt,
    }).from(appUser).orderBy(asc(appUser.createdAt))

    // One query for every membership row, grouped in application code —
    // membership/tenant carry no RLS, so this is a single round trip rather
    // than one query per user.
    const memberships = await db
      .select({ userId: membership.userId, tenantName: tenant.name })
      .from(membership)
      .innerJoin(tenant, eq(membership.tenantId, tenant.id))
    const tenantNamesByUser = new Map<string, string[]>()
    for (const m of memberships) {
      const names = tenantNamesByUser.get(m.userId) ?? []
      names.push(m.tenantName)
      tenantNamesByUser.set(m.userId, names)
    }

    return users.map((u) => ({
      id: u.id, email: u.email, displayName: u.displayName,
      platformAdmin: u.platformAdmin, emailVerified: u.emailVerifiedAt !== null,
      createdAt: u.createdAt, tenantNames: tenantNamesByUser.get(u.id) ?? [],
    }))
  })
}
