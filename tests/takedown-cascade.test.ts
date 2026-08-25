import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, takedownRepo } from '@/lib/db/repos'
import { ActionError } from '@/lib/actions/context'
import { _takedownPerson } from '@/lib/actions/takedown'
import { adminQuery, appQuery, resetDomainTables, expectRejectsWith } from './helpers/db'
import {
  seedTenantWithCurator, seedTenantWithMember, seedPerson, seedContact, seedLinkedMember,
} from './helpers/fixtures'

describe('takedown table', () => {
  beforeEach(resetDomainTables)

  it('permits only one live takedown per person, and allows a second after retraction', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const insert = () => adminQuery(
      `INSERT INTO takedown
         (tenant_id, person_id, requested_at, recorded_by, verification_method, group_id)
       VALUES ($1, $2, now(), $3, 'KNOWN_TO_CURATOR', gen_random_uuid())
       RETURNING id`,
      [tenantId, personId, curatorId],
    )

    const { rows: [first] } = await insert()
    await expect(insert()).rejects.toThrow(/takedown_one_live_per_person/)

    await adminQuery(`UPDATE takedown SET retracted_at = now() WHERE id = $1`, [first.id])
    await expect(insert()).resolves.toBeDefined()
  })

  it('refuses a verification_ref long enough to be a narrative', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    await expect(adminQuery(
      `INSERT INTO takedown
         (tenant_id, person_id, requested_at, recorded_by, verification_method,
          verification_ref, group_id)
       VALUES ($1, $2, now(), $3, 'OTHER', $4, gen_random_uuid())`,
      [tenantId, personId, curatorId, 'x'.repeat(101)],
    )).rejects.toThrow(/takedown_ref_is_a_reference/)
  })

  it('lets app_rw update only retracted_at and retracted_by', async () => {
    // app_rw, not admin: the grant is the subject, so the owner connection
    // would pass this test with the grant wide open.
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const { rows: [row] } = await adminQuery(
      `INSERT INTO takedown
         (tenant_id, person_id, requested_at, recorded_by, verification_method, group_id)
       VALUES ($1, $2, now(), $3, 'KNOWN_TO_CURATOR', gen_random_uuid())
       RETURNING id`,
      [tenantId, personId, curatorId],
    )
    // NOT .rejects.toThrow(/permission denied/) — drizzle wraps the pg error
    // in a DrizzleQueryError whose own message is only "Failed query: …"; the
    // Postgres text lives on .cause, so the bare matcher fails even when the
    // statement was refused for exactly the right reason. expectRejectsWith
    // unwraps the .cause chain instead (tests/helpers/db.ts).
    await expectRejectsWith(
      appQuery(`UPDATE takedown SET requested_at = now() WHERE id = $1`, [row.id]),
      /permission denied/,
    )
    // withTenant, not the bare appQuery pool: takedown has FORCE ROW LEVEL
    // SECURITY, and appQuery never sets app.tenant_id (only withTenant does,
    // src/lib/db/tenant.ts), so an UPDATE through appQuery matches zero rows
    // under RLS and "succeeds" — .resolves.toBeDefined() — identically
    // whether or not the grant actually works. That's AGENTS.md's own
    // documented trap ("RLS is not an error, it is silence") sitting inside
    // the test meant to guard this exact privilege. withTenant runs on the
    // same app_rw pool (src/lib/db/tenant.ts -> src/lib/db/client.ts) with
    // app.tenant_id set, so this assertion is both the restricted role AND a
    // row genuinely visible to it — RETURNING plus a non-null check proves
    // the write actually happened rather than merely not throwing.
    await withTenant(tenantId, async (tx) => {
      const result = await tx.execute(
        sql`UPDATE takedown SET retracted_at = now() WHERE id = ${row.id} RETURNING retracted_at`,
      )
      expect(result.rows).toHaveLength(1)
      expect((result.rows[0] as { retracted_at: Date | null }).retracted_at).not.toBeNull()
    })
  })
})

describe('groupId threading', () => {
  beforeEach(resetDomainTables)

  it('tags the person removal revisions with the caller’s group when given one', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const group = crypto.randomUUID()

    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, personId, curatorId, group))

    const { rows } = await adminQuery(
      `SELECT table_name, field FROM revision WHERE group_id = $1 ORDER BY table_name, field`,
      [group],
    )
    // deleted_at + deleted_by from the person. contactRepo.suppress is
    // unchanged by this task, so no contact_method row is grouped here.
    expect(rows).toEqual([
      { table_name: 'person', field: 'deleted_at' },
      { table_name: 'person', field: 'deleted_by' },
    ])
  })

  it('still groups the person pair by itself when no group is given', async () => {
    // The pre-existing invariant: deleted_at and deleted_by must move together
    // on undo, so softDelete mints its own group when the caller supplies none.
    // A refactor that made groupId required-and-forwarded would silently drop
    // this, and every ordinary "Remove this person" would stop being undoable
    // as a pair.
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, personId, curatorId))

    const { rows } = await adminQuery(
      `SELECT group_id, field FROM revision WHERE table_name = 'person' AND record_id = $1`,
      [personId],
    )
    expect(rows).toHaveLength(2)
    expect(rows[0].group_id).not.toBeNull()
    expect(rows[0].group_id).toBe(rows[1].group_id)
  })
})

describe('takedownRepo', () => {
  beforeEach(resetDomainTables)

  it('liveFor finds a live row and stops finding it once retracted', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const row = await withTenant(tenantId, (tx) => takedownRepo.record(tx, {
      tenantId, personId, requestedAt: new Date('2026-08-01'),
      verificationMethod: 'KNOWN_TO_CURATOR', verificationRef: null, subjectUserId: null,
      groupId: crypto.randomUUID(), recordedBy: curatorId,
    }))

    expect(await withTenant(tenantId, (tx) => takedownRepo.liveFor(tx, personId)))
      .toMatchObject({ id: row.id })

    await withTenant(tenantId, (tx) => takedownRepo.retract(tx, row.id, curatorId))

    expect(await withTenant(tenantId, (tx) => takedownRepo.liveFor(tx, personId)))
      .toBeUndefined()
  })

  it('liveForMany returns only the ids under live takedown, excluding a retracted one', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const other = await seedPerson(tenantId, curatorId)
    // A retracted takedown in the fixture is load-bearing: without it, this
    // test would pass identically whether or not liveForMany's isNull(
    // retractedAt) clause was ever written — see the falsification note in
    // task-3-report.md.
    const retractedPerson = await seedPerson(tenantId, curatorId)

    await withTenant(tenantId, (tx) => takedownRepo.record(tx, {
      tenantId, personId, requestedAt: new Date(),
      verificationMethod: 'IN_PERSON', verificationRef: null, subjectUserId: null,
      groupId: crypto.randomUUID(), recordedBy: curatorId,
    }))
    const retractedRow = await withTenant(tenantId, (tx) => takedownRepo.record(tx, {
      tenantId, personId: retractedPerson, requestedAt: new Date(),
      verificationMethod: 'IN_PERSON', verificationRef: null, subjectUserId: null,
      groupId: crypto.randomUUID(), recordedBy: curatorId,
    }))
    await withTenant(tenantId, (tx) => takedownRepo.retract(tx, retractedRow.id, curatorId))

    const live = await withTenant(tenantId, (tx) =>
      takedownRepo.liveForMany(tx, [personId, other, retractedPerson]))
    expect(live).toEqual(new Set([personId]))
  })

  it('liveForMany returns an empty set for an empty input without querying', async () => {
    const { tenantId } = await seedTenantWithCurator()
    const live = await withTenant(tenantId, (tx) => takedownRepo.liveForMany(tx, []))
    expect(live).toEqual(new Set())
  })

  it('liveForGroup finds a live row by group id and stops finding it once retracted', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const groupId = crypto.randomUUID()
    const row = await withTenant(tenantId, (tx) => takedownRepo.record(tx, {
      tenantId, personId, requestedAt: new Date(),
      verificationMethod: 'KNOWN_TO_CURATOR', verificationRef: null, subjectUserId: null,
      groupId, recordedBy: curatorId,
    }))

    expect(await withTenant(tenantId, (tx) => takedownRepo.liveForGroup(tx, groupId)))
      .toMatchObject({ id: row.id })

    await withTenant(tenantId, (tx) => takedownRepo.retract(tx, row.id, curatorId))

    expect(await withTenant(tenantId, (tx) => takedownRepo.liveForGroup(tx, groupId)))
      .toBeUndefined()
  })

  it('is invisible from another tenant', async () => {
    // RLS is silence, not an error: the wrong tenant sees zero rows and no
    // throw. A liveFor that leaked would make every guard in this feature
    // read another tree's takedowns, which is the one thing Q6 rules out.
    const a = await seedTenantWithCurator()
    const b = await seedTenantWithCurator()
    await withTenant(a.tenantId, (tx) => takedownRepo.record(tx, {
      tenantId: a.tenantId, personId: a.personId, requestedAt: new Date(),
      verificationMethod: 'OTHER', verificationRef: 'ticket-14', subjectUserId: null,
      groupId: crypto.randomUUID(), recordedBy: a.curatorId,
    }))
    expect(await withTenant(b.tenantId, (tx) => takedownRepo.liveFor(tx, a.personId)))
      .toBeUndefined()
  })

  it('liveForGroup is also invisible from another tenant', async () => {
    const a = await seedTenantWithCurator()
    const b = await seedTenantWithCurator()
    const groupId = crypto.randomUUID()
    await withTenant(a.tenantId, (tx) => takedownRepo.record(tx, {
      tenantId: a.tenantId, personId: a.personId, requestedAt: new Date(),
      verificationMethod: 'OTHER', verificationRef: 'ticket-15', subjectUserId: null,
      groupId, recordedBy: a.curatorId,
    }))
    expect(await withTenant(b.tenantId, (tx) => takedownRepo.liveForGroup(tx, groupId)))
      .toBeUndefined()
  })

  it('recordContacts and contactsFor round-trip the suppressed contact ids, and a no-op input inserts nothing', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const contactA = await seedContact(tenantId, personId, curatorId)
    const contactB = await seedContact(tenantId, personId, curatorId)
    const row = await withTenant(tenantId, (tx) => takedownRepo.record(tx, {
      tenantId, personId, requestedAt: new Date(),
      verificationMethod: 'KNOWN_TO_CURATOR', verificationRef: null, subjectUserId: null,
      groupId: crypto.randomUUID(), recordedBy: curatorId,
    }))

    // Empty input must not insert a row (and must not error).
    await withTenant(tenantId, (tx) => takedownRepo.recordContacts(tx, row.id, tenantId, []))
    expect(await withTenant(tenantId, (tx) => takedownRepo.contactsFor(tx, row.id)))
      .toEqual([])

    await withTenant(tenantId, (tx) =>
      takedownRepo.recordContacts(tx, row.id, tenantId, [contactA, contactB]))

    const contacts = await withTenant(tenantId, (tx) => takedownRepo.contactsFor(tx, row.id))
    expect(new Set(contacts)).toEqual(new Set([contactA, contactB]))
  })
})

describe('takedown cascade', () => {
  beforeEach(resetDomainTables)

  it('suppresses the person and every one of their contacts in one transaction', async () => {
    // The mutation this catches: the contact-suppression step dropped. It is
    // silent otherwise — the person page 404s either way and nothing visible
    // changes — which is exactly the gap that made "removed" leave a phone
    // number decryptable by any curator holding an id (D5).
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    const a = await seedContact(tenantId, personId, curatorId, 'MEMBERS')
    const b = await seedContact(tenantId, personId, curatorId, 'CURATORS')

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date('2026-08-01'),
      verificationMethod: 'KNOWN_TO_CURATOR',
    }))

    expect(result.contactsSuppressed).toBe(2)
    const { rows } = await adminQuery(
      `SELECT suppressed_at FROM contact_method WHERE id = ANY($1)`, [[a, b]],
    )
    expect(rows.every((r) => r.suppressed_at !== null)).toBe(true)
    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId],
    )
    expect(p.deleted_at).not.toBeNull()
  })

  it('suppresses a SELF contact the acting curator may not read', async () => {
    // The mutation this catches: swapping _listForPersonUnfiltered for
    // listForPerson. The private contacts are the ones most likely to BE the
    // reason for the request, so leaving them live fails the feature for
    // precisely the people it exists for.
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    const self = await seedContact(tenantId, personId, curatorId, 'SELF')

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'IN_PERSON',
    }))

    const { rows: [row] } = await adminQuery(
      `SELECT suppressed_at FROM contact_method WHERE id = $1`, [self],
    )
    expect(row.suppressed_at).not.toBeNull()
  })

  // Rewritten per the controller's correction: the brief's version asserted
  // the cascade's group covers BOTH contact_method and person revisions,
  // which is the design that was rejected (see takedown.ts's R1 comment and
  // schema.ts's takedownContact header — a group spanning two record types
  // collides with _undoRevisionGroup's single-record check, undo.ts:525-529).
  // Contact revisions are deliberately ungrouped. What the group DOES cover
  // is exactly the two person columns softDelete writes (deleted_at,
  // deleted_by) — and takedown_contact, not the revision group, is how a
  // later retraction finds the suppressed contacts.
  it('groups only the person revisions, and records the suppressed contacts in takedown_contact', async () => {
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    const contactId = await seedContact(tenantId, personId, curatorId)

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'EMAIL_ON_FILE',
    }))

    const { rows: [t] } = await adminQuery(
      `SELECT id, group_id FROM takedown WHERE person_id = $1`, [personId],
    )
    const { rows: groupRows } = await adminQuery(
      `SELECT table_name, field FROM revision WHERE group_id = $1 ORDER BY field`,
      [t.group_id],
    )
    expect(groupRows.map((r) => r.table_name)).toEqual(['person', 'person'])
    expect(groupRows.map((r) => r.field).sort()).toEqual(['deleted_at', 'deleted_by'])

    const { rows: tc } = await adminQuery(
      `SELECT contact_id FROM takedown_contact WHERE takedown_id = $1`, [t.id],
    )
    expect(tc.map((r) => r.contact_id)).toEqual([contactId])
  })

  it('refuses a MEMBER', async () => {
    // The mutation this catches: the gate removed, letting any member complete
    // a takedown. D1 leaves person.ts and family.ts with no role checks at
    // all, so "the surface is member-reachable" is the default here, not the
    // exception.
    const { tenantId, personId, memberCtx } = await seedTenantWithMember()
    await expect(withTenant(tenantId, (tx) => _takedownPerson(memberCtx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))).rejects.toThrow(ActionError)
  })

  it('rolls the person suppression back when the takedown insert fails', async () => {
    // CAUTION — this test proves less than its name suggests: it proves
    // ORDERING plus non-swallowed error propagation, not independently
    // verified Postgres-level atomicity. Falsification during this task
    // (task-4-report.md, falsification 5) found it stays GREEN even when
    // takedownRepo.record is made to run in its own SEPARATE withTenant
    // transaction from softDelete's: the record failure's rejection still
    // propagates up through this test's own outer withTenant call and rolls
    // that back too, regardless of whether softDelete and record actually
    // share one Postgres transaction. What it WOULD catch: a bug that
    // swallows the record failure (a stray .catch() that doesn't rethrow) or
    // that commits softDelete's own transaction independently before
    // attempting record. What it would NOT catch: record silently running in
    // its own transaction, as long as its failure still propagates normally.
    // One transaction, not two writes that happen to be adjacent. A person
    // suppressed with no takedown row is the worst state available: removed
    // from the tree, with every guard in the feature reading "not under
    // takedown" and the read paths therefore still showing their name.
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    await adminQuery(
      `INSERT INTO takedown (tenant_id, person_id, requested_at, recorded_by,
                             verification_method, group_id)
       VALUES ($1, $2, now(), $3, 'OTHER', gen_random_uuid())`,
      [tenantId, personId, curatorId],
    )

    await expect(withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))).rejects.toThrow()

    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId],
    )
    expect(p.deleted_at).toBeNull()
  })
})

describe('takedown membership branch', () => {
  beforeEach(resetDomainTables)

  it('is a no-op, not an error, for a person with no account', async () => {
    // The mutation this catches: reusing _removeMember wholesale. It throws
    // "That person is not a member of this tree" for a non-member, which would
    // roll back the whole cascade for roughly 29 of 32 production people —
    // making the ordinary path the broken one.
    //
    // NOT seedTenantWithCurator()'s own `personId` — that IS the curator's
    // linked person (task-0-report.md: `ctx.linkedPersonId === personId`), so
    // taking IT down would exercise the self-takedown branch, not this one. A
    // fresh, unlinked person is what "no account" actually means here.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id)
    await seedContact(tenantId, personId, ctx.user.id)

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
    }))

    expect(result.membership).toBe('none')
    expect(result.contactsSuppressed).toBe(1)
    expect(result.removedUserId).toBeNull()
    // Read back independently, matching the rigour of the sibling tests in
    // this block: the rule this test guards is that person/contact
    // suppression ALWAYS commits even when the membership step is a no-op --
    // roughly 29 of 32 people in this tree hold no account at all.
    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(p.deleted_at).not.toBeNull()
  })

  it('removes the membership of a linked member who is not the actor', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { personId, userId } = await seedLinkedMember(tenantId, ctx.user.id)

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'EMAIL_ON_FILE',
    }))

    expect(result.membership).toBe('removed')
    expect(result.removedUserId).toBe(userId)
    const { rows } = await adminQuery(
      `SELECT 1 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, userId])
    expect(rows).toHaveLength(0)

    // The mutation this catches: passing the cascade's groupId to the
    // membership revision. That produces a group spanning two distinct
    // (tableName, recordId) pairs -- (person, personId) and (membership,
    // userId) -- which _undoRevisionGroup (undo.ts:525-529) throws on and
    // which collapseRevisionGroups (undo.ts:351-376) would merge into one
    // Activity row with one Undo button. Ungrouped is what _removeMember
    // does for the same write, and matching it is the point.
    const { rows: [rev] } = await adminQuery(
      `SELECT group_id FROM revision WHERE table_name = 'membership' AND record_id = $1`,
      [userId])
    expect(rev.group_id).toBeNull()
  })

  it('suppresses the record but keeps access when a curator takes down their own record', async () => {
    // The likely real request: "I don't want my details in this tree, but I'll
    // keep running it for the family." _removeMember refuses self-removal
    // outright (members.ts:37-41), so reusing it here would refuse the whole
    // takedown. The suppression must still commit, and the result must SAY the
    // access remains — a skip the curator is not told about is a silent one.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const selfPersonId = ctx.linkedPersonId!

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: selfPersonId, requestedAt: new Date(), verificationMethod: 'IN_PERSON',
    }))

    expect(result.membership).toBe('skipped-self')
    expect(result.note).toMatch(/still have curator access/i)
    expect(result.removedUserId).toBeNull()
    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [selfPersonId])
    expect(p.deleted_at).not.toBeNull()
    const { rows } = await adminQuery(
      `SELECT 1 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, ctx.user.id])
    expect(rows).toHaveLength(1)
  })
})

// OWNER FIX, 2026-08-18: takedown.subject_user_id — the account linked to this
// person when the cascade ran. It exists because membership.linked_person_id,
// the only account-to-person link the schema has, is deleted by the cascade
// itself, so every guard that asked the question through membership answered
// "no account" for exactly the case it guarded.
describe('takedown.subject_user_id', () => {
  beforeEach(resetDomainTables)

  it('records the account on the REMOVED branch, captured before the delete', async () => {
    const m = await seedTenantWithMember()
    await withTenant(m.tenantId, (tx) => _takedownPerson(m.ctx, tx, {
      personId: m.memberPersonId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
    }))
    const { rows } = await adminQuery(
      `SELECT subject_user_id FROM takedown WHERE person_id = $1`, [m.memberPersonId])
    expect(rows[0].subject_user_id).toBe(m.memberId)
  })

  it('records the account on the SKIPPED-SELF branch too', async () => {
    // Both branches, one meaning. The masking that reads this column must not
    // have to know which branch ran.
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'IN_PERSON',
    }))
    const { rows } = await adminQuery(
      `SELECT subject_user_id FROM takedown WHERE person_id = $1`, [personId])
    expect(rows[0].subject_user_id).toBe(curatorId)
  })

  it('is NULL for a person who holds no account — roughly 29 of 32 in production', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const stranger = await seedPerson(tenantId, ctx.user.id)
    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: stranger, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    expect(result.membership).toBe('none')
    const { rows } = await adminQuery(
      `SELECT subject_user_id FROM takedown WHERE person_id = $1`, [stranger])
    expect(rows[0].subject_user_id).toBeNull()
  })

  it('is not app-updatable: the column grant still names only retracted_at/retracted_by', async () => {
    // The migration adds a column to a table whose UPDATE grant is
    // column-level (drizzle/0018). A column-level grant names its columns, so
    // one added afterwards is not covered — asserted rather than assumed,
    // because the failure mode is silent: a future writer could "fix" a
    // retraction bug by updating this column and only production would say no.
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const { rows: [row] } = await adminQuery(
      `INSERT INTO takedown
         (tenant_id, person_id, requested_at, recorded_by, verification_method, group_id)
       VALUES ($1, $2, now(), $3, 'KNOWN_TO_CURATOR', gen_random_uuid())
       RETURNING id`,
      [tenantId, personId, curatorId],
    )
    await expectRejectsWith(
      appQuery(`UPDATE takedown SET subject_user_id = $1 WHERE id = $2`, [curatorId, row.id]),
      /permission denied/,
    )
  })

  it('liveForUsers returns only accounts under a LIVE takedown', async () => {
    const m = await seedTenantWithMember()
    const bystander = m.curatorId
    await withTenant(m.tenantId, (tx) => _takedownPerson(m.ctx, tx, {
      personId: m.memberPersonId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const live = await withTenant(m.tenantId, (tx) =>
      takedownRepo.liveForUsers(tx, [m.memberId, bystander]))
    expect([...live]).toEqual([m.memberId])

    await adminQuery(
      `UPDATE takedown SET retracted_at = now() WHERE person_id = $1`, [m.memberPersonId])
    const afterRetraction = await withTenant(m.tenantId, (tx) =>
      takedownRepo.liveForUsers(tx, [m.memberId, bystander]))
    expect(afterRetraction.size).toBe(0)
    // Empty input never touches the database, same contract as liveForMany.
    expect((await withTenant(m.tenantId, (tx) => takedownRepo.liveForUsers(tx, []))).size).toBe(0)
  })

  it('does not cross tenants: liveForUsers in tree B cannot see tree A\'s takedown', async () => {
    const a = await seedTenantWithMember()
    const b = await seedTenantWithCurator()
    await withTenant(a.tenantId, (tx) => _takedownPerson(a.ctx, tx, {
      personId: a.memberPersonId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    const seenFromB = await withTenant(b.tenantId, (tx) =>
      takedownRepo.liveForUsers(tx, [a.memberId]))
    expect(seenFromB.size).toBe(0)
  })
})
