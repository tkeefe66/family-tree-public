import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _createPerson, _addName, _addEvent, _softDeletePerson } from '@/lib/actions/person'
import { _addSpouse, _addChild, _addChildToPerson, _addParent } from '@/lib/actions/family'
import { _undoRevision, listPersonHistory } from '@/lib/actions/undo'
import { adminQuery, resetDomainTables } from './helpers/db'

// END-TO-END REGRESSION SUITE FOR EVERY AUDITED CRITICAL.
//
// Tasks 1-8 each fixed a defect and tested that fix in isolation. This file
// re-runs the auditors' ORIGINAL attack sequences — verbatim from the audit
// reports in .superpowers/sdd/2026-08-06-phase-1b-tree/ — end to end, as one
// suite, so a future refactor that quietly reopens one of them fails loudly.
// Every test drives the real actions (never the repos directly for the
// attacking step) and asserts BOTH the rejection/recorded revision AND the
// resulting database state: a rejected action must leave no partial rows.
//
// This file adds no production code and must never be made to pass by
// weakening an assertion — it is the plan's only independent verification
// that the Criticals are actually closed.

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

// The newest revision id for (tableName, recordId, field), read over
// adminQuery's separate connection so it only ever sees COMMITTED rows.
// Every step of every sequence below is therefore its own committed
// withTenant() call — deliberately, not incidentally: Postgres freezes now()
// for the lifetime of a transaction, so two revisions written inside one
// transaction share an identical changed_at and this ORDER BY can't tell
// them apart. Same pattern as tests/undo.test.ts:40.
async function latestRevisionId(tableName: string, recordId: string, field: string): Promise<string> {
  const row = await adminQuery(
    `SELECT id FROM revision WHERE table_name = $1 AND record_id = $2 AND field = $3
     ORDER BY changed_at DESC LIMIT 1`,
    [tableName, recordId, field],
  )
  expect(row.rowCount).toBe(1)
  return row.rows[0].id
}

/** A brand-new person with one preferred BIRTH name, via the real create action. */
async function newPerson(given: string): Promise<string> {
  const { personId } = await withTenant(
    fixture.tenantId, (tx) => _createPerson(ctx, tx, { given, sex: 'U' }),
  )
  return personId
}

/** Every person occupying a partner slot on a union that `personId` is a child of. */
async function parentIdsOf(personId: string): Promise<string[]> {
  const r = await adminQuery(
    `SELECT u.partner_a_id, u.partner_b_id FROM child_link cl
     JOIN family_union u ON u.id = cl.union_id
     WHERE cl.person_id = $1`,
    [personId],
  )
  return r.rows.flatMap(
    (row) => [row.partner_a_id, row.partner_b_id].filter((x): x is string => x !== null),
  )
}

describe('audit-dag F1 — an ancestor of the union\'s OTHER partner is offered as a child', () => {
  // audit-dag.md, F1 (Critical), "Reachable sequence (all four steps are
  // ordinary UI clicks, no tampering)":
  //   1. Create Y. On Y's page -> Add parent -> new person M. (M is Y's mother.)
  //   2. Create X with no recorded parents. On X's page -> Add spouse ->
  //      choose existing Y. This creates union U = (X, Y).
  //   3. On X's page -> Add child. The picker computes ancestorsOf(X) = {}
  //      (X has no parents), so exclude = {X}. M is listed.
  //   4. Choose M. Form posts unionId = U. _addChild sees M != X and M != Y
  //      and inserts the link.
  // Result in the audit: M is a child of (X, Y) and also Y's mother — cycle
  // Y -> M -> Y. The picker structurally cannot catch this: it only ever
  // knows the page's own person, never the union's other partner.
  it('rejects adding the spouse\'s mother as a child of the couple\'s union, and lands nothing', async () => {
    const yId = await newPerson('Y')
    const { parentId: mId } = await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: yId, parent: { given: 'M', sex: 'F' },
    }))
    const xId = await newPerson('X')
    const { unionId } = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: xId, spouse: { existingId: yId }, unionType: 'MARRIAGE',
    }))

    await expect(
      withTenant(fixture.tenantId, (tx) => _addChild(ctx, tx, {
        unionId, child: { existingId: mId },
      })),
    ).rejects.toThrow(/own ancestor/i)

    // Nothing partial: M is still nobody's child anywhere in the tenant, the
    // union gained no children at all, and its partner slots are untouched.
    expect(await parentIdsOf(mId)).toEqual([])
    const childrenOfUnion = await adminQuery(
      `SELECT 1 FROM child_link WHERE union_id = $1`, [unionId])
    expect(childrenOfUnion.rowCount).toBe(0)
    const union = await adminQuery(
      `SELECT partner_a_id, partner_b_id FROM family_union WHERE id = $1`, [unionId])
    expect(union.rows[0]).toMatchObject({ partner_a_id: xId, partner_b_id: yId })
    // Y's own parentage is unchanged — M is still Y's mother, nothing swapped.
    expect(await parentIdsOf(yId)).toEqual([mId])
  })
})

describe('audit-dag F3 — a soft-deleted intermediate hides the chain from the guard', () => {
  // audit-dag.md, F3 (Critical), "Reachable sequence":
  //   1. Build A -> B -> C through the normal add-parent flow.
  //   2. On B's details page -> DangerZone -> remove B (softDeletePersonAction).
  //   3. On C's page -> Add child. ancestorsOf(C) now returns [] — the walk
  //      dies at the soft-deleted B — so exclude = {C}. A is listed. Select A.
  //      A is now C's child.
  //   4. On B's details page, click "Undo removal".
  // Result in the audit: the full chain is live again — A -> B -> C -> A.
  // The cycle is already latent after step 3; step 4 merely makes it visible.
  // So step 3 is the step that must reject: the guard has to see the graph
  // INCLUDING soft-deleted nodes.
  it('rejects the add at step 3, so undoing the removal can never close the loop', async () => {
    const aId = await newPerson('A')
    const bId = await newPerson('B')
    const cId = await newPerson('C')
    await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: aId, child: { existingId: bId },
    }))
    await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: bId, child: { existingId: cId },
    }))
    await withTenant(fixture.tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: bId }))

    // Step 3 — the one the audit says succeeds. It must not.
    await expect(
      withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
        personId: cId, child: { existingId: aId },
      })),
    ).rejects.toThrow(/own ancestor/i)

    // Nothing partial: _addChildToPerson scaffolds the (C, null) union BEFORE
    // delegating to the guarded _addChild, so a guard that threw after the
    // insert had already committed would leave that stray union behind.
    expect(await parentIdsOf(aId)).toEqual([])
    const strayUnion = await adminQuery(
      `SELECT 1 FROM family_union WHERE partner_a_id = $1 OR partner_b_id = $1`, [cId])
    expect(strayUnion.rowCount).toBe(0)

    // Step 4 — the removal-undo the audit relies on. It now restores B into a
    // still-acyclic A -> B -> C, because step 3 never landed.
    const removalRevision = await latestRevisionId('person', bId, 'deleted_at')
    await withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId: removalRevision }))

    const restored = await adminQuery(`SELECT deleted_at FROM person WHERE id = $1`, [bId])
    expect(restored.rows[0].deleted_at).toBeNull()
    expect(await parentIdsOf(bId)).toEqual([aId])
    expect(await parentIdsOf(cId)).toEqual([bId])
    expect(await parentIdsOf(aId)).toEqual([])
  })
})

describe('audit-dag F4 — undo restores a partner slot with no invariant check', () => {
  // audit-dag.md, "Undo-Path Verdict", "Concrete sequence — cycle via
  // partner-slot restore" (all five steps are normal button clicks):
  //   1. Create Y; on Y's page Add child -> new person C. U = (Y, null).
  //   2. On C's page Add parent -> X. Open-slot branch fills partner_b_id.
  //      R1 = partner_b_id: null -> X.
  //   3. /app/activity -> Undo R1. U = (Y, null). Records R2 = X -> null.
  //   4. On C's page Add child -> existing X. The picker's guard is genuinely
  //      CORRECT at this moment — X is not an ancestor of C — so X is offered
  //      and accepted.
  //   5. /app/activity -> Undo R2. old_value = X, so partner_b_id = X again.
  // Result in the audit: cycle X -> C -> X. No picker change can prevent it;
  // undo moved the graph underneath a check that had already passed.
  it('rejects the undo at step 5, leaving the slot empty and no undo revision', async () => {
    const yId = await newPerson('Y')
    const cId = await newPerson('C')
    const xId = await newPerson('X')

    const { unionId } = await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: yId, child: { existingId: cId },
    }))
    await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: cId, parent: { existingId: xId },
    }))
    const r1 = await latestRevisionId('family_union', unionId, 'partner_b_id')
    await withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId: r1 }))
    const r2 = await latestRevisionId('family_union', unionId, 'partner_b_id')
    expect(r2).not.toBe(r1)
    await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: cId, child: { existingId: xId },
    }))

    await expect(
      withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId: r2 })),
    ).rejects.toThrow(/own ancestor/i)

    // Nothing partial: the slot is still empty (X was NOT restored as C's
    // parent), X is still only C's child, and the refused undo recorded no
    // revision of its own — a guard that threw after applyFieldUpdate, or
    // after recordRevisions, would show up in one of these three.
    const union = await adminQuery(
      `SELECT partner_a_id, partner_b_id FROM family_union WHERE id = $1`, [unionId])
    expect(union.rows[0]).toMatchObject({ partner_a_id: yId, partner_b_id: null })
    expect(await parentIdsOf(cId)).toEqual([yId])
    expect(await parentIdsOf(xId)).toEqual([cId])
    const undoRevision = await adminQuery(
      `SELECT 1 FROM revision WHERE reason = $1`, [`undo:${r2}`])
    expect(undoRevision.rowCount).toBe(0)
  })
})

describe('audit-dataloss C1 — a silently-demoted name leaves no trace and undo can zero out preference', () => {
  // audit-dataloss.md, Finding 1 (Critical), sequence:
  //   1. createPersonAction creates person P with birth name A, isPreferred true.
  //   2/3. A second preferred name B arrives; nameRepo's bulk-clear flips A's
  //      is_preferred true -> false with NO revision row written for A.
  //   4. The user undoes the one history entry that does exist, and there is
  //      no companion logic to restore A.
  // Result in the audit: P has ZERO preferred names, and nothing anywhere
  // records that A was ever demoted or when.
  it('records the demotion in history, and undoing it leaves exactly one preferred name', async () => {
    const personId = await newPerson('Ada')
    const birthName = await adminQuery(
      `SELECT id FROM person_name WHERE person_id = $1`, [personId])
    expect(birthName.rowCount).toBe(1)
    const aId: string = birthName.rows[0].id

    const { nameId: bId } = await withTenant(fixture.tenantId, (tx) => _addName(ctx, tx, {
      personId, type: 'NICKNAME', given: 'Addie', makePreferred: true,
    }))

    // The demotion of A must exist as a real revision (true -> false), and
    // must be visible in the person-details History query — the audit's core
    // complaint was that this transition was permanently unrecorded.
    const demotionId = await latestRevisionId('person_name', aId, 'is_preferred')
    const demotion = await adminQuery(
      `SELECT old_value, new_value FROM revision WHERE id = $1`, [demotionId])
    expect(demotion.rows[0]).toMatchObject({ old_value: true, new_value: false })

    const history = await withTenant(
      fixture.tenantId, (tx) => listPersonHistory(tx, [personId, aId, bId]),
    )
    expect(history.some((r) => r.id === demotionId
      && r.tableName === 'person_name' && r.field === 'is_preferred')).toBe(true)

    // Undoing the demotion restores A — and must not leave BOTH preferred.
    await withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId: demotionId }))

    const preferred = await adminQuery(
      `SELECT id FROM person_name WHERE person_id = $1 AND is_preferred = true`, [personId])
    expect(preferred.rows.map((r) => r.id)).toEqual([aId])
    const all = await adminQuery(
      `SELECT id, is_preferred FROM person_name WHERE person_id = $1 ORDER BY id`, [personId])
    expect(all.rowCount).toBe(2) // B still exists — soft-delete only, nothing destroyed
    expect(all.rows.find((r) => r.id === bId).is_preferred).toBe(false)
  })
})

describe('audit-dataloss C2 — a preferred event demoted by a second one leaves no trace', () => {
  // audit-dataloss.md, Finding 3 (Critical) — "the single most directly
  // reachable violation in the codebase: it needs only two ordinary
  // 'add a birth fact, mark preferred' actions through the normal UI":
  //   1. addEventAction({ ..., type: 'BIRTH', date: {text:'1923'},
  //      makePreferred: true }) -> Event1 inserted, isPreferred true.
  //   2. addEventAction({ ..., type: 'BIRTH', date: {text:'1924'},
  //      makePreferred: true }) -> eventRepo.create's bulk UPDATE flips
  //      Event1's is_preferred true -> false with NO revision written.
  // Result in the audit: permanent, total loss of the fact that Event1 was
  // ever preferred, and of the moment and actor that changed it.
  it('records the demotion in history, and leaves exactly one preferred BIRTH event', async () => {
    const personId = await newPerson('Bram')

    const { eventId: firstId } = await withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: personId, type: 'BIRTH',
      date: { text: '1923' }, makePreferred: true,
    }))
    const { eventId: secondId } = await withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: personId, type: 'BIRTH',
      date: { text: '1924' }, makePreferred: true,
    }))

    const demotionId = await latestRevisionId('event', firstId, 'is_preferred')
    const demotion = await adminQuery(
      `SELECT old_value, new_value, changed_by FROM revision WHERE id = $1`, [demotionId])
    // The audit's loss was threefold — THAT it happened, WHEN, and by WHOM.
    expect(demotion.rows[0]).toMatchObject({
      old_value: true, new_value: false, changed_by: userId,
    })

    const history = await withTenant(
      fixture.tenantId, (tx) => listPersonHistory(tx, [personId, firstId, secondId]),
    )
    expect(history.some((r) => r.id === demotionId
      && r.tableName === 'event' && r.field === 'is_preferred')).toBe(true)

    // Both assertions coexist (nothing destroyed), exactly one is preferred.
    const events = await adminQuery(
      `SELECT id, is_preferred FROM event
       WHERE subject_type = 'PERSON' AND subject_id = $1 AND type = 'BIRTH'`,
      [personId],
    )
    expect(events.rowCount).toBe(2)
    expect(events.rows.filter((r) => r.is_preferred).map((r) => r.id)).toEqual([secondId])
  })
})
