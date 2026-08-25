import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { personRepo } from '@/lib/db/repos'
import { type MemberCtx } from '@/lib/actions/context'
import { _updatePerson } from '@/lib/actions/person'
import { _addChildToPerson, _addParent } from '@/lib/actions/family'
import { _undoRevision } from '@/lib/actions/undo'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  userId = u.rows[0].id
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
    [fixture.tenantId, userId],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  // CURATOR since 2026-08-18 — see the same note in tests/undo.test.ts. These
  // tests exercise the checked-write/staleness path, not permissions.
  ctx = { user, tenantId: fixture.tenantId, role: 'CURATOR', linkedPersonId: null }
})

// The newest revision id for (tableName, recordId, field). Uses adminQuery
// (a separate connection) rather than a shared `tx`, so each step below is
// its own committed withTenant() call — deliberately, not incidentally:
// Postgres freezes now() for the lifetime of a transaction, so two revisions
// written inside the SAME transaction get an IDENTICAL changed_at and
// `ORDER BY changed_at DESC LIMIT 1` can't reliably tell them apart. Separate
// committed transactions give each revision a distinct real wall-clock time.
// Same pattern as tests/undo.test.ts's latestRevisionId.
async function latestRevisionId(tableName: string, recordId: string, field: string): Promise<string> {
  const row = await adminQuery(
    `SELECT id FROM revision WHERE table_name = $1 AND record_id = $2 AND field = $3
     ORDER BY changed_at DESC LIMIT 1`,
    [tableName, recordId, field],
  )
  expect(row.rowCount).toBe(1)
  return row.rows[0].id
}

describe('undo is a checked write', () => {
  it('refuses to restore a partner slot that would close a cycle (audit-dag F4)', async () => {
    const personY = await withTenant(fixture.tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: fixture.tenantId }))
    const personC = await withTenant(fixture.tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: fixture.tenantId }))
    const personX = await withTenant(fixture.tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: fixture.tenantId }))

    // 1. Y is a parent of C, leaving union (Y, null).
    const { unionId } = await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: personY.id, child: { existingId: personC.id },
    }))
    // 2. X fills the open slot. R1 = partner_b_id: null -> X.
    await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: personC.id, parent: { existingId: personX.id },
    }))
    const r1 = await latestRevisionId('family_union', unionId, 'partner_b_id')
    // 3. Undo R1. Slot empties; X is no longer C's parent. Records R2.
    await withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: r1 }))
    const r2 = await latestRevisionId('family_union', unionId, 'partner_b_id')
    // 4. X becomes C's child — legitimately allowed right now.
    await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: personC.id, child: { existingId: personX.id },
    }))
    // 5. Undoing R2 would restore X to the parent slot, closing X -> C -> X.
    await expect(
      withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: r2 })),
    ).rejects.toThrow(/own ancestor/i)
  })

  it('refuses to apply a revision whose field has since changed (audit-dag F5)', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, notes: 'first',
    }))
    const rev = await latestRevisionId('person', fixture.people.joseph, 'notes')
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, notes: 'second',
    }))
    await expect(
      withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: rev })),
    ).rejects.toThrow(/changed since/i)
    const after = await adminQuery(`SELECT notes FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(after.rows[0].notes).toBe('second') // 'second' was NOT clobbered
  })

  it('still undoes the most recent change to a field', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, notes: 'only',
    }))
    const rev = await latestRevisionId('person', fixture.people.joseph, 'notes')
    await expect(
      withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: rev })),
    ).resolves.toEqual({ undone: true })
  })

  it('undo-of-undo still round-trips', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, notes: 'A',
    }))
    const r1 = await latestRevisionId('person', fixture.people.joseph, 'notes')
    await withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: r1 }))
    const r2 = await latestRevisionId('person', fixture.people.joseph, 'notes')
    await withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: r2 }))
    const after = await adminQuery(`SELECT notes FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(after.rows[0].notes).toBe('A')
  })
})
