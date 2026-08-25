import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import {
  _addSpouse, _setUnionEvent, _updateUnion, _updateUnionDetails, LEAVE_MARRIAGE_MESSAGE,
} from '@/lib/actions/family'
import { _addEvent } from '@/lib/actions/person'
import { _undoRevision } from '@/lib/actions/undo'
import { adminQuery, resetDomainTables } from './helpers/db'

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
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
  undoCtx = { ...ctx, role: 'CURATOR' }
})

/** Live (not soft-deleted) union events of one type, newest info first. */
const liveEvents = (unionId: string, type: string) => adminQuery(
  `SELECT e.id, e.date_text, e.place_id, e.is_preferred, p.raw_text AS place
     FROM event e LEFT JOIN place p ON p.id = e.place_id
    WHERE e.subject_type = 'UNION' AND e.subject_id = $1
      AND e.type = $2 AND e.deleted_at IS NULL
    ORDER BY e.created_at`, [unionId, type])

async function marriedCouple(): Promise<string> {
  const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
    personId: fixture.people.joseph,
    spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
    unionType: 'MARRIAGE',
    marriedOn: { text: '1962' }, marriedAtText: "St Mary's, Boston",
  }))
  return out.unionId
}

describe('_setUnionEvent corrects in place', () => {
  it('updates the existing preferred event rather than creating a second one', async () => {
    const unionId = await marriedCouple()
    const before = await liveEvents(unionId, 'MARRIAGE')
    expect(before.rows).toHaveLength(1)
    const originalId = before.rows[0].id

    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1963' }, placeText: "St Mary's, Boston",
    }))

    const after = await liveEvents(unionId, 'MARRIAGE')
    // Both assertions matter, and they catch different mutations. An
    // always-create implementation leaves the demoted original live (only its
    // is_preferred flag flips — clearPreferredEvents does not soft-delete),
    // so it stacks a second LIVE row and the length check below catches it
    // first. A hypothetical implementation that also retired the original
    // (create-and-soft-delete) would pass the length check but produce a
    // fresh id, which the id check below catches instead: the surviving row
    // must be the SAME assertion revised, not a replacement wearing its slot.
    expect(after.rows).toHaveLength(1)
    expect(after.rows[0].id).toBe(originalId)
    expect(after.rows[0].date_text).toBe('1963')
  })

  it('records the correction as a revision on that event, not a new insert', async () => {
    const unionId = await marriedCouple()
    const eventId = (await liveEvents(unionId, 'MARRIAGE')).rows[0].id

    // placeText is the already-recorded place, not blank: this test's intent
    // is a date-only correction, and now that placeText is required, blank
    // here would mean "clear the place" (Finding 1) — exactly the hazard this
    // test used to hide by only asserting on date_text.
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1963' }, placeText: "St Mary's, Boston",
    }))

    const revs = await adminQuery(
      `SELECT old_value, new_value FROM revision
        WHERE table_name = 'event' AND record_id = $1 AND field = 'date_text'`, [eventId])
    expect(revs.rows).toHaveLength(1)
    expect(revs.rows[0].new_value).toBe('1963')
  })

  it('clears the place when the place is submitted blank', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
    }))
    const rows = (await liveEvents(unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].place_id).toBeNull()
  })

  it('keeps a recorded place when only the date is corrected', async () => {
    const unionId = await marriedCouple()   // records place "St Mary's, Boston"
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1963' }, placeText: "St Mary's, Boston",
    }))
    const rows = (await liveEvents(unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].place).toBe("St Mary's, Boston")
    expect(rows[0].date_text).toBe('1963')
  })
})

describe('_setUnionEvent clears by soft-deleting', () => {
  it('soft-deletes the event when both date and place are blank', async () => {
    const unionId = await marriedCouple()
    const eventId = (await liveEvents(unionId, 'MARRIAGE')).rows[0].id

    const out = await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '  ' }, placeText: '  ',
    }))
    expect(out.eventId).toBeNull()

    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(0)
    // Soft, not hard — app_rw has no DELETE grant and nothing is destroyed.
    const row = await adminQuery(
      `SELECT deleted_at, deleted_by FROM event WHERE id = $1`, [eventId])
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0].deleted_at).not.toBeNull()
    expect(row.rows[0].deleted_by).toBe(ctx.user.id)
  })

  it('is a no-op when there was nothing recorded to clear', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    // Scoped to THIS union's events, not a bare count(*) over the table: an
    // unscoped delta stays zero even if the call wrote an event somewhere it
    // shouldn't and soft-deleted another, and it would also be perturbed by
    // any unrelated row the fixture happens to leave behind.
    const eventCount = () => adminQuery(
      `SELECT count(*)::int AS n FROM event WHERE subject_type = 'UNION' AND subject_id = $1`,
      [out.unionId])
    const before = await eventCount()
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))
    const after = await eventCount()
    expect(after.rows[0].n).toBe(before.rows[0].n)
    expect(after.rows[0].n).toBe(0)
  })
})

describe('_setUnionEvent still creates when nothing exists', () => {
  it('records a marriage on a union that had none — the write-once gap', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
    }))
    const rows = (await liveEvents(out.unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].date_text).toBe('1962')
    expect(rows[0].is_preferred).toBe(true)
  })

  it('re-records after a clear by creating a fresh event', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1970' }, placeText: '',
    }))
    const rows = (await liveEvents(unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].date_text).toBe('1970')
  })
})

const unionRow = (unionId: string) => adminQuery(
  `SELECT type, is_current FROM family_union WHERE id = $1`, [unionId])

describe('union type changes', () => {
  it('allows PARTNERSHIP → MARRIAGE — the gap being fixed', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE',
    }))
    expect((await unionRow(out.unionId)).rows[0].type).toBe('MARRIAGE')
  })

  // Both destinations. A test that only covers PARTNERSHIP passes against a
  // destination-keyed guard, which is the hole this rule was rewritten to close.
  for (const nextType of ['PARTNERSHIP', 'UNKNOWN'] as const) {
    it(`refuses MARRIAGE → ${nextType} while a marriage is recorded`, async () => {
      const unionId = await marriedCouple()
      await expect(
        withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, { unionId, type: nextType })),
      ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)
      // Refused means nothing moved.
      expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
      const revs = await adminQuery(
        `SELECT count(*)::int AS n FROM revision
          WHERE table_name = 'family_union' AND record_id = $1 AND field = 'type'`, [unionId])
      expect(revs.rows[0].n).toBe(0)
    })

    it(`allows MARRIAGE → ${nextType} once the marriage is cleared`, async () => {
      const unionId = await marriedCouple()
      await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
        unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
      }))
      await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, { unionId, type: nextType }))
      expect((await unionRow(unionId)).rows[0].type).toBe(nextType)
    })
  }

  it('allows MARRIAGE → MARRIAGE (no departure) with a marriage recorded', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: false,
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })

  it('refuses a union from another tenant and writes nothing', async () => {
    const other = await seedSullivanFixture()
    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
        unionId: other.unions.ellenDaniel, type: 'MARRIAGE',
      })),
    ).rejects.toThrow(ActionError)
    const revs = await adminQuery(
      `SELECT count(*)::int AS n FROM revision
        WHERE table_name = 'family_union' AND record_id = $1`, [other.unions.ellenDaniel])
    expect(revs.rows[0].n).toBe(0)
  })

  it('refuses a soft-deleted union', async () => {
    const unionId = await marriedCouple()
    await adminQuery(`UPDATE family_union SET deleted_at = now() WHERE id = $1`, [unionId])
    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, { unionId, isCurrent: false })),
    ).rejects.toThrow(ActionError)
  })
})

describe('_updateUnionDetails', () => {
  // The headline gap. fixture.unions.bridgetUnknown is precisely the shape:
  // type UNKNOWN with partner_b_id NULL, scaffolded by recording Daniel's
  // parentage — a union that today can never be marked married at all. It is
  // also the empty-partner-slot case the page header has to survive, so one
  // fixture covers both.
  it('marks a scaffolded UNKNOWN union married and dates the wedding in one call', async () => {
    const unionId = fixture.unions.bridgetUnknown
    expect((await unionRow(unionId)).rows[0].type).toBe('UNKNOWN')

    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      marriage: { date: { text: '1962' }, placeText: 'Cork' },
    }))

    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
    const rows = (await liveEvents(unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].date_text).toBe('1962')
    expect(rows[0].place).toBe('Cork')
  })

  it('recording a divorce ends the union in the same transaction', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      divorce: { date: { text: '1975' }, placeText: '' },
    }))
    const row = (await unionRow(unionId)).rows[0]
    // Both, deliberately: deriveMaritalStatus excludes a union with a divorce
    // event from "current" on its own, so the status would read DIVORCED even
    // if is_current were missed. Only the column assertion catches that.
    expect(row.is_current).toBe(false)
    expect((await liveEvents(unionId, 'DIVORCE')).rows[0].date_text).toBe('1975')
  })

  it('divorce wins over an isCurrent: true submitted alongside it', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      divorce: { date: { text: '1975' }, placeText: '' },
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })

  // The asymmetry the spec states: the relationship did end, and quietly
  // marking it current again would forge a claim nobody made.
  it('clearing a divorce leaves the union ended', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true, divorce: { date: { text: '1975' }, placeText: '' },
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: false, divorce: { date: { text: '' }, placeText: '' },
    }))
    expect((await liveEvents(unionId, 'DIVORCE')).rows).toHaveLength(0)
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })

  // Companion to the test above: clearing the divorce does not restore
  // is_current on its own, but clearing it AND explicitly choosing current in
  // the Status control does. Together they pin the asymmetry — pure clearing
  // leaves it ended; clearing plus an explicit Status choice makes it current.
  it('clearing a divorce and choosing current in the Status control makes the union current again', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true, divorce: { date: { text: '1975' }, placeText: '' },
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true, divorce: { date: { text: '' }, placeText: '' },
    }))
    expect((await liveEvents(unionId, 'DIVORCE')).rows).toHaveLength(0)
    expect((await unionRow(unionId)).rows[0].is_current).toBe(true)
  })

  it('will not mark a union current while a divorce is on record', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      divorce: { date: { text: '1975' }, placeText: '' },
    }))
    // The divorce section is not resent — as it would not be for a union whose
    // type no longer renders it — and the checkbox says current.
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })

  it('lets the Status control re-mark a union current when no divorce is recorded', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: false,
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(true)
  })

  it('refuses the whole submit and writes nothing when leaving MARRIAGE with a wedding recorded', async () => {
    const unionId = await marriedCouple()
    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
        unionId, type: 'PARTNERSHIP', isCurrent: false,
      })),
    ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)
    const row = (await unionRow(unionId)).rows[0]
    expect(row.type).toBe('MARRIAGE')
    expect(row.is_current).toBe(true)   // the isCurrent half rolled back too
  })
})

/** Newest revision on one column of one row — the revision Activity's Undo
 * button carries. Asserts it found exactly one so a test can never pass by
 * undoing a revision it did not mean. */
const latestRevision = async (
  tableName: string, recordId: string, field: string,
): Promise<string> => {
  const rev = await adminQuery(
    `SELECT id FROM revision
      WHERE table_name = $1 AND record_id = $2 AND field = $3
      ORDER BY changed_at DESC LIMIT 1`, [tableName, recordId, field])
  expect(rev.rows).toHaveLength(1)
  return rev.rows[0].id
}

const latestUnionRevision = (unionId: string, field: string): Promise<string> =>
  latestRevision('family_union', unionId, field)

describe('undo cannot leave a marriage event on a non-marriage union', () => {
  it('refuses to undo a PARTNERSHIP → MARRIAGE change while a wedding is recorded', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
    }))

    const revisionId = await latestUnionRevision(out.unionId, 'type')
    await expect(
      withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId })),
    ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)

    // Refused means the union still says what the recorded wedding implies.
    expect((await unionRow(out.unionId)).rows[0].type).toBe('MARRIAGE')
    expect((await liveEvents(out.unionId, 'MARRIAGE')).rows).toHaveLength(1)
  })

  it('still allows the undo once the wedding is cleared', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))

    const revisionId = await latestUnionRevision(out.unionId, 'type')
    await withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId }))
    expect((await unionRow(out.unionId)).rows[0].type).toBe('PARTNERSHIP')
  })

  // is_current carries no such rule — a union can end without a divorce record,
  // and undoing that is ordinary. Pinned so the guard is shown to be scoped to
  // the column it is about rather than freezing the whole table.
  it('leaves is_current undo alone', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId, isCurrent: false,
    }))
    const revisionId = await latestUnionRevision(unionId, 'is_current')
    await withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(true)
  })
})

// The same invariant approached from the other side (fix round 1). The guard
// above stops the UNION moving away from MARRIAGE; these stop the EVENT
// moving back underneath a union that has legitimately stopped being one.
// eventRepo.softDelete groups deleted_at with deleted_by, so every one of
// these restores runs through _undoRevisionGroup — the group path is where
// this door is actually reachable, not defensive symmetry.
describe('undo cannot restore a marriage event onto a non-marriage union', () => {
  const MARRIAGE_ONLY_MESSAGE = 'A marriage date or place only applies to a marriage.'

  /** The review's probe, and the legitimate sequence that reaches it: record a
   * wedding, clear it, retype the union now that nothing contradicts the new
   * type — then reach for Undo on the cleared wedding. */
  async function clearedWeddingThenRetyped(nextType: 'PARTNERSHIP' | 'UNKNOWN'): Promise<{
    unionId: string; eventId: string
  }> {
    const unionId = await marriedCouple()
    const eventId = (await liveEvents(unionId, 'MARRIAGE')).rows[0].id
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))
    // Allowed, and correctly so: no live marriage event contradicts it.
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, { unionId, type: nextType }))
    return { unionId, eventId }
  }

  // Both destinations, for the same reason the type-change tests cover both:
  // a rule that only knew about PARTNERSHIP would leave UNKNOWN as a hole.
  for (const nextType of ['PARTNERSHIP', 'UNKNOWN'] as const) {
    it(`refuses to restore a cleared wedding onto a ${nextType} union`, async () => {
      const { unionId, eventId } = await clearedWeddingThenRetyped(nextType)

      const revisionId = await latestRevision('event', eventId, 'deleted_at')
      await expect(
        withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId })),
      ).rejects.toThrow(MARRIAGE_ONLY_MESSAGE)

      // Refused means the contradiction never existed: no live wedding, and
      // the union still holds the type the user chose.
      expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(0)
      expect((await unionRow(unionId)).rows[0].type).toBe(nextType)
      // Grouped undo is atomic — the deleted_by half must not have been
      // written either.
      const row = await adminQuery(
        `SELECT deleted_at, deleted_by FROM event WHERE id = $1`, [eventId])
      expect(row.rows[0].deleted_at).not.toBeNull()
      expect(row.rows[0].deleted_by).toBe(ctx.user.id)
    })
  }

  // Negative control: the guard must refuse the contradiction, not freeze
  // event restores. Undoing a cleared wedding on a union that is STILL a
  // marriage is the ordinary case Undo exists for.
  it('restores a cleared wedding onto a union that is still a MARRIAGE', async () => {
    const unionId = await marriedCouple()
    const eventId = (await liveEvents(unionId, 'MARRIAGE')).rows[0].id
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(0)

    const revisionId = await latestRevision('event', eventId, 'deleted_at')
    await withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId }))

    const rows = (await liveEvents(unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe(eventId)
    expect(rows[0].date_text).toBe('1962')
  })

  // A partnership can end, so no rule applies to a divorce: restoring one
  // onto a non-marriage union contradicts nothing and must still work.
  it('leaves a restored DIVORCE event alone on a PARTNERSHIP union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'DIVORCE', date: { text: '1975' }, placeText: '',
    }))
    const eventId = (await liveEvents(out.unionId, 'DIVORCE')).rows[0].id
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'DIVORCE', date: { text: '' }, placeText: '',
    }))

    const revisionId = await latestRevision('event', eventId, 'deleted_at')
    await withTenant(fixture.tenantId, (tx) => _undoRevision(undoCtx, tx, { revisionId }))

    const rows = (await liveEvents(out.unionId, 'DIVORCE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].date_text).toBe('1975')
    expect((await unionRow(out.unionId)).rows[0].type).toBe('PARTNERSHIP')
  })
})

// The same invariant, third writer (final whole-branch review). _addEvent is
// the generic add-a-fact path: BOTH subjectType and type come from its caller,
// so it can name a wedding on any union it is handed. Not reachable from a
// browser today — src/lib/actions/* are plain functions, not 'use server', and
// the only route-local caller hardcodes subjectType: 'PERSON' — but the rule is
// only centralised if every writer actually asks it, and the next caller added
// here will not re-derive it. Shaped after the sibling refusal test in
// tests/union-events.test.ts: refused means no event AND no place scaffolded.
describe('_addEvent will not put a marriage on a non-marriage union', () => {
  const MARRIAGE_ONLY_MESSAGE = 'A marriage date or place only applies to a marriage.'

  /** Every event on this union, live or not — a refusal must leave no row at
   * all, not a soft-deleted one. */
  const allUnionEvents = (unionId: string) => adminQuery(
    `SELECT type FROM event WHERE subject_type = 'UNION' AND subject_id = $1`, [unionId])

  const placeCount = () => adminQuery(
    `SELECT count(*)::int AS n FROM place WHERE tenant_id = $1`, [fixture.tenantId])

  async function partnership(): Promise<string> {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    return out.unionId
  }

  it('refuses a MARRIAGE event on a PARTNERSHIP union and writes nothing', async () => {
    const unionId = await partnership()
    const placesBefore = await placeCount()

    await expect(
      withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
        subjectType: 'UNION', subjectId: unionId, type: 'MARRIAGE',
        date: { text: '1962' }, placeText: "St Mary's, Boston", makePreferred: true,
      })),
    ).rejects.toThrow(MARRIAGE_ONLY_MESSAGE)

    expect((await allUnionEvents(unionId)).rows).toHaveLength(0)
    // The guard runs before placeRepo.findOrCreate, so the refusal does not
    // leave an orphan place behind on its way out.
    expect((await placeCount()).rows[0].n).toBe(placesBefore.rows[0].n)
  })

  // Negative control: scoped to the contradiction, not a blanket refusal of
  // union events. A wedding on a union that really is a marriage is the
  // ordinary case, and must still land — place and all.
  it('still allows a MARRIAGE event on a MARRIAGE union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))

    await withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'UNION', subjectId: out.unionId, type: 'MARRIAGE',
      date: { text: '1962' }, placeText: "St Mary's, Boston", makePreferred: true,
    }))

    const rows = (await liveEvents(out.unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].date_text).toBe('1962')
    expect(rows[0].place).toBe("St Mary's, Boston")
  })
})

describe('leaving MARRIAGE while clearing the wedding in one submit', () => {
  // The refusal says "clear the marriage date and place before changing this".
  // Doing precisely that, in one save, has to work — otherwise the message
  // describes an action the app rejects.
  it('succeeds, soft-deleting the wedding and changing the type', async () => {
    const unionId = await marriedCouple()   // MARRIAGE with a wedding recorded

    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'PARTNERSHIP', isCurrent: true,
      marriage: { date: { text: '' }, placeText: '' },
    }))

    expect((await unionRow(unionId)).rows[0].type).toBe('PARTNERSHIP')
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(0)
  })

  // The guard still has to bite when the user is NOT clearing — leaving
  // MARRIAGE while keeping a wedding date is the contradiction it exists for.
  it('is still refused when the wedding is kept', async () => {
    const unionId = await marriedCouple()
    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
        unionId, type: 'PARTNERSHIP', isCurrent: true,
        marriage: { date: { text: '1872' }, placeText: '' },
      })),
    ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)

    // Refused means nothing moved — including the event this submit touched.
    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(1)
  })

  // And the ordering that already existed must survive: a scaffolded UNKNOWN
  // union marked married and dated in one save still needs type-before-event,
  // because _setUnionEvent asserts against the union's STORED type.
  it('still records a wedding on a union being marked married in the same submit', async () => {
    const unionId = fixture.unions.bridgetUnknown
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      marriage: { date: { text: '1885' }, placeText: 'Cork' },
    }))
    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
    expect((await liveEvents(unionId, 'MARRIAGE')).rows[0].date_text).toBe('1885')
  })

  // Fix round 1. assertMarriageAllowedOn sat ABOVE the blank-both retraction
  // branch in _setUnionEvent, so a blank MARRIAGE patch was never a free
  // no-op — it still asserted, against whatever type was stored at the time.
  // Hoisting the clear above the type write (this task's own change) made
  // that assert run against the PRE-change type: mark a scaffolded UNKNOWN
  // union married with no date ("they were married, I don't know when," the
  // commonest case there is) and the clear branch fired against the still-
  // stored UNKNOWN, refusing the save outright.
  it('marks a scaffolded union married with the wedding left blank', async () => {
    const unionId = fixture.unions.bridgetUnknown
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      marriage: { date: { text: '' }, placeText: '' },
    }))
    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
  })

  // The repair this fix also unlocks: a union already carrying a live
  // MARRIAGE event under a non-MARRIAGE type (reachable only by the
  // pre-existing multi-live-event gap, or by direct data manipulation) could
  // not be fixed through this form, because the one action that would fix it
  // — clearing — was the one refused. Retraction now needs no authorising by
  // the union's type, so this must succeed rather than throw.
  it('repairs a union that already holds a live MARRIAGE event under a non-MARRIAGE type', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await adminQuery(
      `INSERT INTO event
         (tenant_id, subject_type, subject_id, type, date_text, is_preferred)
       VALUES ($1, 'UNION', $2, 'MARRIAGE', '1962', true)`,
      [fixture.tenantId, out.unionId],
    )
    expect((await liveEvents(out.unionId, 'MARRIAGE')).rows).toHaveLength(1)

    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId: out.unionId, type: 'PARTNERSHIP', isCurrent: true,
      marriage: { date: { text: '' }, placeText: '' },
    }))

    expect((await liveEvents(out.unionId, 'MARRIAGE')).rows).toHaveLength(0)
  })

  // The ordering change means a refusal can now land AFTER a write inside the
  // transaction: the clear's soft-delete has already happened when
  // _updateUnion throws. _updateUnionDetails' header stakes that on atomicity
  // rather than ordering — "a throw rolls that soft-delete back along with the
  // rest" — and nothing exercised it, so the safety claim rested on reading
  // the code. This makes it a test.
  //
  // Two competing live MARRIAGE assertions are what open the window;
  // findLiveUnionEvent's header sanctions them ("competing claims, not mess"),
  // and pickPreferred returns only one. The clear retracts pickPreferred's
  // choice, _updateUnion then finds the survivor and refuses the departure —
  // a refusal reached with one soft-delete already written.
  it('rolls the clear back when the guard refuses after it', async () => {
    const unionId = await marriedCouple()
    await adminQuery(
      `INSERT INTO event
         (tenant_id, subject_type, subject_id, type, date_text, is_preferred)
       VALUES ($1, 'UNION', $2, 'MARRIAGE', '1965', false)`,
      [fixture.tenantId, unionId],
    )
    const eventIds = (await liveEvents(unionId, 'MARRIAGE')).rows.map((r) => r.id)
    expect(eventIds).toHaveLength(2)

    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
        unionId, type: 'PARTNERSHIP', isCurrent: true,
        marriage: { date: { text: '' }, placeText: '' },
      })),
    ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)

    // Both assertions survive: the soft-delete that had already landed is gone
    // with the transaction, not merely undone-looking.
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(2)
    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')

    // And the append-only log is untouched. Scoped to these three records, not
    // a bare count(*): the fixture writes revisions of its own, so a global
    // count would pass for the wrong reason.
    const revs = await adminQuery(
      `SELECT count(*)::int AS n FROM revision WHERE record_id = ANY($1::uuid[])`,
      [[unionId, ...eventIds]],
    )
    expect(revs.rows[0].n).toBe(0)
  })
})
