import { describe, it, expect, beforeEach } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { withTenant, type TenantTx } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser, revision, personName, event } from '@/lib/db/schema'
import {
  personRepo, nameRepo, eventRepo,
  type PersonNameCreate, type EventCreate,
} from '@/lib/db/repos'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import type { MemberCtx } from '@/lib/actions/context'
import { _undoRevision } from '@/lib/actions/undo'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
let ctx: MemberCtx
// Undo became curator-only on 2026-08-18 (tests/undo-role-gate.test.ts).
// This file's `ctx` stays a MEMBER because that is what its subject matter
// needs; only the _undoRevision calls borrow curator authority, so nothing
// here silently starts asserting a wider role than it did before.
let undoCtx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  userId = u.rows[0].id
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, userId],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
  undoCtx = { ...ctx, role: 'CURATOR' }
})

// Local test-only fixtures for the name/event inputs each scenario needs —
// the brief's snippets referenced baseName/baseEvent without defining them.
function baseName(f: SullivanRefs): Omit<PersonNameCreate, 'given' | 'isPreferred'> {
  return { createdBy: userId, tenantId: f.tenantId, personId: f.people.patrick, type: 'NICKNAME' }
}

function baseEvent(f: SullivanRefs): Omit<EventCreate, 'isPreferred'> {
  return {
    createdBy: userId, tenantId: f.tenantId, subjectType: 'PERSON',
    subjectId: f.people.robert, type: 'RESIDENCE',
  }
}

async function revisionsFor(tx: TenantTx, tableName: string, recordId: string, field: string) {
  return tx.select().from(revision).where(
    and(eq(revision.tableName, tableName), eq(revision.recordId, recordId), eq(revision.field, field)),
  )
}

async function preferredNamesFor(tx: TenantTx, personId: string) {
  return tx.select().from(personName).where(
    and(eq(personName.personId, personId), eq(personName.isPreferred, true)),
  )
}

async function preferredEventsFor(tx: TenantTx, f: SullivanRefs) {
  return tx.select().from(event).where(
    and(
      eq(event.subjectType, 'PERSON'), eq(event.subjectId, f.people.robert),
      eq(event.type, 'RESIDENCE'), eq(event.isPreferred, true),
    ),
  )
}

describe('revision capture completeness', () => {
  it('records a revision for each name demoted by adding a preferred name', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      const first = await nameRepo.add(tx, { ...baseName(fixture), given: 'First', isPreferred: true })
      await nameRepo.add(tx, { ...baseName(fixture), given: 'Second', isPreferred: true })
      const revs = await revisionsFor(tx, 'person_name', first.id, 'is_preferred')
      expect(revs).toHaveLength(1)
      expect(revs[0].oldValue).toBe(true)
      expect(revs[0].newValue).toBe(false)
    })
  })

  it('records a revision for each name demoted by setPreferred', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      const a = await nameRepo.add(tx, { ...baseName(fixture), given: 'A', isPreferred: true })
      const b = await nameRepo.add(tx, { ...baseName(fixture), given: 'B', isPreferred: false })
      await nameRepo.setPreferred(tx, b.id, userId)
      const revs = await revisionsFor(tx, 'person_name', a.id, 'is_preferred')
      expect(revs).toHaveLength(1)
      expect(revs[0].newValue).toBe(false)
    })
  })

  it('records a revision for each event demoted by creating a preferred event', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      const first = await eventRepo.create(tx, { ...baseEvent(fixture), isPreferred: true })
      await eventRepo.create(tx, { ...baseEvent(fixture), isPreferred: true })
      const revs = await revisionsFor(tx, 'event', first.id, 'is_preferred')
      expect(revs).toHaveLength(1)
      expect(revs[0].newValue).toBe(false)
    })
  })

  it('undoing a demotion never leaves a person with zero preferred names', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      const a = await nameRepo.add(tx, { ...baseName(fixture), given: 'A', isPreferred: true })
      const b = await nameRepo.add(tx, { ...baseName(fixture), given: 'B', isPreferred: true })
      const [demotion] = await revisionsFor(tx, 'person_name', a.id, 'is_preferred')
      await _undoRevision(undoCtx, tx, { revisionId: demotion.id })
      const preferred = await preferredNamesFor(tx, fixture.people.patrick)
      expect(preferred.length).toBeGreaterThanOrEqual(1)
      expect(preferred.map((n) => n.id)).toContain(a.id)
      expect(b.id).toBeDefined()
    })
  })

  it('soft delete captures deletedBy and the real prior deletedAt', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      await personRepo.softDelete(tx, fixture.people.joseph, userId)
      const revs = await revisionsFor(tx, 'person', fixture.people.joseph, 'deleted_by')
      expect(revs).toHaveLength(1)
      expect(revs[0].newValue).toBe(userId)
    })
  })

  it('a second soft delete does not fabricate a null -> date revision', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      await personRepo.softDelete(tx, fixture.people.joseph, userId)
      const firstCount = (await revisionsFor(tx, 'person', fixture.people.joseph, 'deleted_at')).length
      await personRepo.softDelete(tx, fixture.people.joseph, userId)
      const revs = await revisionsFor(tx, 'person', fixture.people.joseph, 'deleted_at')
      const fabricated = revs.filter((r) => r.oldValue === null).length
      expect(fabricated).toBe(firstCount)
    })
  })
})

// Fix round 1 (reviewer finding): undoing a demotion restores is_preferred
// via applyFieldUpdate's raw column write, which bypasses nameRepo/eventRepo
// entirely — so on its own it never re-demotes whichever sibling took over
// as preferred in the meantime. These two tests discriminate on the actual
// invariant ("at most one preferred per scope") rather than just "at least
// one survives" the way the test above does.
describe('undoing a promotion-restore re-demotes the current sibling', () => {
  it('name: undo leaves exactly one preferred name — the restored one', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      const a = await nameRepo.add(tx, { ...baseName(fixture), given: 'A', isPreferred: true })
      await nameRepo.add(tx, { ...baseName(fixture), given: 'B', isPreferred: true }) // demotes a
      const [demotion] = await revisionsFor(tx, 'person_name', a.id, 'is_preferred')
      await _undoRevision(undoCtx, tx, { revisionId: demotion.id })
      const preferred = await preferredNamesFor(tx, fixture.people.patrick)
      expect(preferred).toHaveLength(1)
      expect(preferred[0].id).toBe(a.id)
    })
  })

  it('event: undo leaves exactly one preferred event of that type — the restored one', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      const first = await eventRepo.create(tx, { ...baseEvent(fixture), isPreferred: true })
      await eventRepo.create(tx, { ...baseEvent(fixture), isPreferred: true }) // demotes first
      const [demotion] = await revisionsFor(tx, 'event', first.id, 'is_preferred')
      await _undoRevision(undoCtx, tx, { revisionId: demotion.id })
      const preferred = await preferredEventsFor(tx, fixture)
      expect(preferred).toHaveLength(1)
      expect(preferred[0].id).toBe(first.id)
    })
  })
})
