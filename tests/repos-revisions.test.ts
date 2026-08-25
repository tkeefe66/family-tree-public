import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, eventRepo, contactRepo, nameRepo } from '@/lib/db/repos'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 't') RETURNING id`)
  tenantId = res.rows[0].id
})

// NOTE on structure: adminQuery runs on a separate DB connection/pool from the
// app-role transaction inside withTenant (see tests/helpers/db.ts — adminPool
// vs. the pool behind db in tenant.ts). Postgres MVCC means a second connection
// cannot see rows written by a still-open transaction on another connection, so
// every adminQuery assertion below runs *after* its withTenant() call has
// resolved (i.e. after the transaction commits), never nested inside one.

describe('revision capture', () => {
  it('update writes one revision row per changed field with old and new values', async () => {
    const p = await withTenant(tenantId, async (tx) => {
      const created = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId, notes: 'original' })
      await personRepo.update(tx, created.id, { notes: 'corrected', sexAtBirth: 'F' }, TEST_ACTOR)
      return created
    })
    const revs = await adminQuery(
      `SELECT field, old_value, new_value FROM revision WHERE record_id = $1 ORDER BY field`, [p.id])
    expect(revs.rows.map((r) => r.field)).toEqual(['notes', 'sex_at_birth'])
    expect(revs.rows[0].old_value).toBe('original')
    expect(revs.rows[0].new_value).toBe('corrected')
  })

  it('soft delete sets deleted_at, hides from list, writes a revision', async () => {
    const { person: p, list } = await withTenant(tenantId, async (tx) => {
      const created = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      await personRepo.softDelete(tx, created.id, TEST_ACTOR)
      const list = await personRepo.list(tx)
      return { person: created, list }
    })
    expect(list).toHaveLength(0)
    const revs = await adminQuery(
      `SELECT 1 FROM revision WHERE record_id = $1 AND field = 'deleted_at'`, [p.id])
    expect(revs.rowCount).toBe(1)
  })

  it('no-op update writes no revision rows', async () => {
    const p = await withTenant(tenantId, async (tx) => {
      const created = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId, notes: 'same' })
      await personRepo.update(tx, created.id, { notes: 'same' }, TEST_ACTOR)
      return created
    })
    const revs = await adminQuery(`SELECT 1 FROM revision WHERE record_id = $1`, [p.id])
    expect(revs.rowCount).toBe(0)
  })

  it('patch key explicitly set to undefined is not treated as a change', async () => {
    const p = await withTenant(tenantId, async (tx) => {
      const created = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId, notes: 'kept' })
      await personRepo.update(tx, created.id, { notes: undefined, sexAtBirth: 'F' }, TEST_ACTOR)
      return created
    })
    const revs = await adminQuery(
      `SELECT field FROM revision WHERE record_id = $1`, [p.id])
    expect(revs.rows.map((r) => r.field)).toEqual(['sex_at_birth'])
  })
})

describe('event repo', () => {
  it('create + update captures revisions, softDelete hides from list', async () => {
    const { event: e, listAfterDelete } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const created = await eventRepo.create(tx, {
        createdBy: TEST_ACTOR,
        tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', description: 'orig',
      })
      await eventRepo.update(tx, created.id, { description: 'changed' }, TEST_ACTOR)
      await eventRepo.softDelete(tx, created.id, TEST_ACTOR)
      const listAfterDelete = await eventRepo.list(tx)
      return { event: created, listAfterDelete }
    })
    const revs = await adminQuery(
      `SELECT field FROM revision WHERE record_id = $1 ORDER BY changed_at`, [e.id])
    // `deleted_by` is here, and was not before 2026-08-18. It is not a new
    // write: softDelete has always set deleted_by = actor. What changed is
    // that `actor` can no longer be undefined, so the column actually MOVES
    // (null -> the actor's id) and recordRevisions stops dropping it as a
    // no-op. The two deletion fields must travel together on undo — that is
    // what the group_id on this pair is for (see personRepo.softDelete) — so
    // the old two-row expectation was pinning the unattributed case, not an
    // intended shape.
    expect(revs.rows.map((r) => r.field)).toEqual(['description', 'deleted_at', 'deleted_by'])
    expect(listAfterDelete).toHaveLength(0)
  })
})

describe('contact repo', () => {
  it('stores no plaintext, round-trips through reveal, dedupes by hash', async () => {
    const { c, dup, revealed } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const c = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'PHONE_MOBILE', rawValue: '(212) 555-0142',
      })
      const revealed = await contactRepo.reveal(tx, c.id, {
        userId: '11111111-1111-1111-1111-111111111111', role: 'CURATOR', personId: p.id,
      })
      const dup = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'PHONE_MOBILE', rawValue: '212-555-0142',
      })
      return { c, dup, revealed }
    })
    expect(revealed).toBe('+12125550142')
    expect(dup.valueHash).toBe(c.valueHash)
    const raw = await adminQuery(`SELECT value_encrypted, value_hash FROM contact_method WHERE id = $1`, [c.id])
    expect(Buffer.from(raw.rows[0].value_encrypted).toString('latin1')).not.toContain('2125550142')
  })

  it('contact update revision is redacted: change recorded, values absent', async () => {
    const c = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const created = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'PHONE_MOBILE', rawValue: '212-555-0142',
      })
      await contactRepo.update(tx, created.id, '212-555-0199', TEST_ACTOR)
      return created
    })
    const revs = await adminQuery(
      `SELECT old_value, new_value, redacted FROM revision WHERE record_id = $1`, [c.id])
    expect(revs.rowCount).toBeGreaterThan(0)
    for (const r of revs.rows) {
      expect(r.redacted).toBe(true)
      expect(r.old_value).toBeNull()
      expect(r.new_value).toBeNull()
    }
  })

  it('suppressed contacts are absent from list', async () => {
    const { personId, contactId } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const created = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'EMAIL', rawValue: 'aunt@example.com',
      })
      return { personId: p.id, contactId: created.id }
    })
    await adminQuery(`UPDATE contact_method SET suppressed_at = now() WHERE id = $1`, [contactId])
    const list = await withTenant(tenantId, (tx) => contactRepo.listForPerson(
      tx, personId, { userId: 'test-actor', role: 'CURATOR', personId },
    ))
    expect(list).toHaveLength(0)
  })

  it('revision table rejects UPDATE even from admin', async () => {
    await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId, notes: 'a' })
      await personRepo.update(tx, p.id, { notes: 'b' }, TEST_ACTOR)
    })
    await expect(
      adminQuery(`UPDATE revision SET reason = 'tamper'`),
    ).rejects.toThrow(/append-only/)
  })
})

// Editing an existing name had no repo method at all until 2026-08-14 — only
// add() and setPreferred() — so correcting a typo meant adding a SECOND name
// and promoting it, leaving the wrong one on the record permanently.
//
// undo.ts's WHITELIST has covered given/middle/surname/suffix/type on
// person_name the whole time, so the undo half was built for an edit that never
// arrived. Recording revisions here is what connects them.
describe('name repo update', () => {
  it('corrects a name in place and records one revision per changed field', async () => {
    const { nameId } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const n = await nameRepo.add(tx, {
        createdBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'BIRTH',
        given: 'Jonh', middle: null, surname: 'Sullivan', suffix: null, isPreferred: true,
      })
      await nameRepo.update(tx, n.id, { given: 'John' }, TEST_ACTOR)
      return { nameId: n.id }
    })

    const row = await adminQuery(`SELECT given, surname FROM person_name WHERE id = $1`, [nameId])
    expect(row.rows[0].given).toBe('John')
    expect(row.rows[0].surname).toBe('Sullivan') // untouched field survives

    const revs = await adminQuery(
      `SELECT field, old_value, new_value FROM revision WHERE record_id = $1 ORDER BY field`, [nameId])
    expect(revs.rows.map((r) => r.field)).toEqual(['given'])
    expect(revs.rows[0].old_value).toBe('Jonh')
    expect(revs.rows[0].new_value).toBe('John')
  })

  it('writes no revision when nothing actually changed', async () => {
    const { nameId } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const n = await nameRepo.add(tx, {
        createdBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'BIRTH',
        given: 'Mary', middle: null, surname: 'Kelly', suffix: null, isPreferred: true,
      })
      await nameRepo.update(tx, n.id, { given: 'Mary' }, TEST_ACTOR)
      return { nameId: n.id }
    })
    const revs = await adminQuery(`SELECT field FROM revision WHERE record_id = $1`, [nameId])
    expect(revs.rows).toHaveLength(0)
  })
})
