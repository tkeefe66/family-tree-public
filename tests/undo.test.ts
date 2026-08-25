import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import {
  personRepo, nameRepo, unionRepo, eventRepo, contactRepo,
} from '@/lib/db/repos'
import { listPeople } from '@/lib/db/queries/profile'
import { type MemberCtx } from '@/lib/actions/context'
import { _updatePerson, _setPreferredName, _updateEvent } from '@/lib/actions/person'
import {
  _undoRevision, listRevisionsFor, listRecentRevisions, listPersonHistory,
  collapseRevisionGroups, isUndoOffered, WHITELIST, FIELD_LABELS,
} from '@/lib/actions/undo'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
let tenantId: string
let ctx: MemberCtx

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  userId = u.rows[0].id
  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Undo Family', 'undo-family') RETURNING id`)
  tenantId = t.rows[0].id
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
    [tenantId, userId],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  // CURATOR since 2026-08-18, when _undoRevision gained its role check. This
  // file is about undo MECHANICS; the role here is a fixture detail, and its
  // previous value (MEMBER) was arbitrary rather than an assertion that a
  // member may undo. The role itself is the subject of
  // tests/undo-role-gate.test.ts, so these 41 tests staying green must never
  // be read as evidence about permissions.
  ctx = { user, tenantId, role: 'CURATOR', linkedPersonId: null }
})

// Fetches the most recent revision row for (recordId, field) — every scenario
// below mutates then reads back through adminQuery (a separate connection),
// so this always runs after the mutating withTenant() call has committed.
async function latestRevisionId(recordId: string, field: string): Promise<string> {
  const row = await adminQuery(
    `SELECT id FROM revision WHERE record_id = $1 AND field = $2 ORDER BY changed_at DESC LIMIT 1`,
    [recordId, field],
  )
  expect(row.rowCount).toBe(1)
  return row.rows[0].id
}

type Scenario = { table: string; field: string; recordId: string; expectedOriginal: unknown }

async function personScenario(): Promise<Scenario> {
  const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId, sexAtBirth: 'U' }))
  await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, sex: 'F' }))
  return { table: 'person', field: 'sex_at_birth', recordId: p.id, expectedOriginal: 'U' }
}

async function personNameScenario(): Promise<Scenario> {
  const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
  await withTenant(tenantId, (tx) => nameRepo.add(tx, {
    tenantId, personId: p.id, type: 'BIRTH', given: 'First', isPreferred: true, createdBy: userId,
  }))
  const second = await withTenant(tenantId, (tx) => nameRepo.add(tx, {
    tenantId, personId: p.id, type: 'NICKNAME', given: 'Second', isPreferred: false, createdBy: userId,
  }))
  await withTenant(tenantId, (tx) => _setPreferredName(ctx, tx, { nameId: second.id }))
  return { table: 'person_name', field: 'is_preferred', recordId: second.id, expectedOriginal: false }
}

async function familyUnionScenario(): Promise<Scenario> {
  const u = await withTenant(tenantId, (tx) => unionRepo.create(tx, {
    tenantId, type: 'UNKNOWN', createdBy: userId,
  }))
  await withTenant(tenantId, (tx) => unionRepo.update(tx, u.id, { type: 'MARRIAGE' }, userId))
  return { table: 'family_union', field: 'type', recordId: u.id, expectedOriginal: 'UNKNOWN' }
}

async function childLinkScenario(): Promise<Scenario> {
  const parent = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
  const union = await withTenant(tenantId, (tx) => unionRepo.create(tx, {
    tenantId, partnerAId: parent.id, type: 'UNKNOWN', createdBy: userId,
  }))
  const child = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
  const link = await withTenant(tenantId, (tx) => unionRepo.addChild(tx, {
    tenantId, unionId: union.id, personId: child.id,
    relationshipToParentA: 'UNKNOWN', relationshipToParentB: 'UNKNOWN', createdBy: userId,
  }))
  await withTenant(tenantId, (tx) => unionRepo.updateChild(tx, link.id, { relationshipToParentA: 'ADOPTED' }, userId))
  return { table: 'child_link', field: 'relationship_to_parent_a', recordId: link.id, expectedOriginal: 'UNKNOWN' }
}

async function eventScenario(): Promise<Scenario> {
  const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
  const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
    tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE', description: 'orig', createdBy: userId,
  }))
  await withTenant(tenantId, (tx) => eventRepo.update(tx, e.id, { description: 'changed' }, userId))
  return { table: 'event', field: 'description', recordId: e.id, expectedOriginal: 'orig' }
}

describe('§12 gate: revision log restores prior state on undo for every mutable table', () => {
  it('restores the original field value and records a new undo:<id> revision, for each of the five tables', async () => {
    const scenarios = [
      await personScenario(),
      await personNameScenario(),
      await familyUnionScenario(),
      await childLinkScenario(),
      await eventScenario(),
    ]
    expect(scenarios.map((s) => s.table)).toEqual(
      ['person', 'person_name', 'family_union', 'child_link', 'event'],
    )

    for (const s of scenarios) {
      const revisionId = await latestRevisionId(s.recordId, s.field)

      await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))

      const after = await adminQuery(`SELECT ${s.field} FROM ${s.table} WHERE id = $1`, [s.recordId])
      expect(after.rows[0][s.field]).toEqual(s.expectedOriginal)

      const undoRevisionId = await latestRevisionId(s.recordId, s.field)
      const undoRev = await adminQuery(`SELECT reason FROM revision WHERE id = $1`, [undoRevisionId])
      expect(undoRev.rows[0].reason).toBe(`undo:${revisionId}`)
    }
  })
})

// I-fix 1 (final whole-branch review). Task 9's marital-status override is
// written by personRepo.update like any other person column, so it records a
// revision, listPersonHistory returns it, and HistoryList renders an Undo
// button on it — but marital_status_override was missing from WHITELIST.person,
// so that button was the only one on the page guaranteed to fail.
describe('marital-status override is undoable (whitelisted)', () => {
  it('undoing the override restores the previous value, not just null', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    // Two edits, so the restored value is a real prior override rather than
    // the null every fresh person starts with — a whitelist bug would be
    // invisible if "before" and "unchanged" looked the same.
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: p.id, maritalStatusOverride: 'SINGLE',
    }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: p.id, maritalStatusOverride: 'WIDOWED',
    }))

    const revisionId = await latestRevisionId(p.id, 'marital_status_override')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))

    const after = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [p.id])
    expect(after.rows[0].marital_status_override).toBe('SINGLE')

    // Recorded as an ordinary append-only undo revision, like every other field.
    const undoRev = await adminQuery(
      `SELECT reason FROM revision WHERE id = $1`,
      [await latestRevisionId(p.id, 'marital_status_override')])
    expect(undoRev.rows[0].reason).toBe(`undo:${revisionId}`)
  })

  it('and undoing again clears it back to null (derived from unions once more)', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: p.id, maritalStatusOverride: 'SINGLE',
    }))

    const revisionId = await latestRevisionId(p.id, 'marital_status_override')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))

    const after = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [p.id])
    expect(after.rows[0].marital_status_override).toBeNull()
  })

  // The reader of the feed does not care that the column is an *override* of
  // a derived value — that distinction is the schema's. The raw enum value
  // still shows through, exactly as sex_at_birth's does ("U → F"); undo.ts has
  // no enum-humanising mechanism and the display labels live in src/app.
  it('reads as "Marital status", never as a snake_case column name', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: p.id, maritalStatusOverride: 'WIDOWED',
    }))

    const revs = await withTenant(tenantId, (tx) => listPersonHistory(tx, [p.id]))
    const rev = revs.find((r) => r.field === 'marital_status_override')
    expect(rev?.summary).toBe('Marital status: (empty) → WIDOWED')
    expect(rev?.summary).not.toContain('marital_status_override')
    expect(rev?.summary).not.toContain('override')
  })
})

describe('soft-delete undo restores visibility', () => {
  it('person: undoing deleted_at makes the person reappear in listPeople', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, p.id, userId))

    const hidden = await withTenant(tenantId, (tx) => listPeople(tx))
    expect(hidden.map((c) => c.id)).not.toContain(p.id)

    const revisionId = await latestRevisionId(p.id, 'deleted_at')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))

    const row = await adminQuery(`SELECT deleted_at FROM person WHERE id = $1`, [p.id])
    expect(row.rows[0].deleted_at).toBeNull()

    const restored = await withTenant(tenantId, (tx) => listPeople(tx))
    expect(restored.map((c) => c.id)).toContain(p.id)
  })

  it('event: undoing deleted_at makes the event reappear in eventRepo.list', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', createdBy: userId,
    }))
    await withTenant(tenantId, (tx) => eventRepo.softDelete(tx, e.id, userId))

    const hidden = await withTenant(tenantId, (tx) => eventRepo.list(tx))
    expect(hidden.map((x) => x.id)).not.toContain(e.id)

    const revisionId = await latestRevisionId(e.id, 'deleted_at')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))

    const restored = await withTenant(tenantId, (tx) => eventRepo.list(tx))
    expect(restored.map((x) => x.id)).toContain(e.id)
  })
})

// I3 (final whole-branch review). Task 4 made softDelete write deleted_by
// alongside deleted_at; nothing grouped them, so undoing a removal restored
// deleted_at and left a live person still carrying a deleted_by. Task 5's
// group_id primitive is the fix.
describe('soft delete records deleted_at + deleted_by as one group (I3)', () => {
  it('writes exactly two revisions sharing one non-null group_id', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, p.id, userId))

    const revs = await adminQuery(
      `SELECT field, group_id FROM revision WHERE record_id = $1 ORDER BY field`, [p.id])
    expect(revs.rows.map((r) => r.field)).toEqual(['deleted_at', 'deleted_by'])
    expect(revs.rows[0].group_id).not.toBeNull()
    expect(revs.rows[0].group_id).toBe(revs.rows[1].group_id)
  })

  it('person: undoing EITHER member clears both columns', async () => {
    for (const field of ['deleted_at', 'deleted_by'] as const) {
      const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
      await withTenant(tenantId, (tx) => personRepo.softDelete(tx, p.id, userId))

      const before = await adminQuery(
        `SELECT deleted_at, deleted_by FROM person WHERE id = $1`, [p.id])
      expect(before.rows[0].deleted_at).not.toBeNull()
      expect(before.rows[0].deleted_by).toBe(userId)

      // Undo through the deleted_by half specifically on the second pass —
      // that's the row the Activity feed used to render as a bare UUID with
      // its own button, and undoing it alone did nothing to the removal.
      const revisionId = await latestRevisionId(p.id, field)
      await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))

      const after = await adminQuery(
        `SELECT deleted_at, deleted_by FROM person WHERE id = $1`, [p.id])
      expect(after.rows[0]).toMatchObject({ deleted_at: null, deleted_by: null })

      const restored = await withTenant(tenantId, (tx) => listPeople(tx))
      expect(restored.map((c) => c.id)).toContain(p.id)
    }
  })

  it('event: undoing the deleted_by half restores the event too', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', createdBy: userId,
    }))
    await withTenant(tenantId, (tx) => eventRepo.softDelete(tx, e.id, userId))

    const revisionId = await latestRevisionId(e.id, 'deleted_by')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))

    const after = await adminQuery(
      `SELECT deleted_at, deleted_by FROM event WHERE id = $1`, [e.id])
    expect(after.rows[0]).toMatchObject({ deleted_at: null, deleted_by: null })
    const list = await withTenant(tenantId, (tx) => eventRepo.list(tx))
    expect(list.map((x) => x.id)).toContain(e.id)
  })
})

// M1 / T5k. A grouped write undoes atomically, so rendering it as N rows with
// N buttons meant clicking one undid all of them and left the rest
// hard-erroring. Both renderers (activity/page.tsx, HistoryList.tsx) collapse
// through this helper.
describe('collapseRevisionGroups (M1 / T5k)', () => {
  it('renders a grouped date edit as one row carrying one undoable revision id', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1850-01-01', dateEnd: '1860-12-31',
      dateText: 'between 1850 and 1860', createdBy: userId,
    }))
    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: e.id, date: { text: '11 May 1923' },
    }))

    const raw = await withTenant(tenantId, (tx) => listPersonHistory(tx, [e.id]))
    expect(raw).toHaveLength(5) // five columns, five revisions

    const collapsed = collapseRevisionGroups(raw)
    expect(collapsed).toHaveLength(1)
    // A date re-parse moves five columns, but four of them (qualifier,
    // precision, start, end) are DERIVED from the text the user actually
    // typed — listing all five spelled the derivation out in raw column names
    // and buried the one line a reader cares about. The group now shows its
    // headline field only. Nothing is lost: the undo is atomic over the whole
    // group either way, which the assertion below still proves.
    expect(collapsed[0].summary).toBe('Date: between 1850 and 1860 → 11 May 1923')
    for (const column of ['date_qualifier', 'date_precision', 'date_start', 'date_end']) {
      expect(collapsed[0].summary).not.toContain(column)
    }
    // And the single remaining button still undoes the whole group.
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: collapsed[0].id }))
    const after = await adminQuery(`SELECT date_text FROM event WHERE id = $1`, [e.id])
    expect(after.rows[0].date_text).toBe('between 1850 and 1860')
  })

  it('leaves ungrouped rows untouched and in place', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: 'a' }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: 'b' }))

    const raw = await withTenant(tenantId, (tx) => listPersonHistory(tx, [p.id]))
    expect(collapseRevisionGroups(raw).map((r) => r.id)).toEqual(raw.map((r) => r.id))
  })

  it('a removal names the person it removed, so the feed can be read at all', async () => {
    // The Activity feed offered an Undo button on rows that named only the
    // ACTOR — "Removed by Tom Keefe" over "— Tom Keefe" — so a curator could
    // not tell WHICH person a removal was about and was undoing blind.
    // `subject` is what makes the row identifiable. Reported from the QA walk,
    // 2026-08-19.
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => nameRepo.add(tx, {
      createdBy: userId, tenantId, personId: p.id, type: 'BIRTH',
      given: 'Jane', surname: 'Doe', isPreferred: true,
    }))
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, p.id, userId))

    const collapsed = collapseRevisionGroups(
      await withTenant(tenantId, (tx) => listRecentRevisions(tx)),
    ).filter((r) => r.recordId === p.id)

    expect(collapsed[0].subject).toBe('Jane Doe')
  })

  it('a removal collapses to one row, with the remover on the byline rather than a raw UUID', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, p.id, userId))

    const collapsed = collapseRevisionGroups(
      await withTenant(tenantId, (tx) => listRecentRevisions(tx)),
    ).filter((r) => r.recordId === p.id)

    expect(collapsed).toHaveLength(1)
    // The summary no longer repeats the actor: the feed prints changedByName
    // on its own line directly beneath, and duplicating it there was what
    // crowded out the subject.
    expect(collapsed[0].summary).toBe('Removed')
    expect(collapsed[0].changedByName).toBe('Actor') // still reaches the reader
    expect(collapsed[0].summary).not.toContain(userId) // the UUID never reaches the feed
    expect(collapsed[0].summary).not.toContain('deleted_') // nor does the column name
  })
})

// The address review's BLOCKING finding 2, third defect. /app/activity gated
// UndoButton on `!r.recordExists` alone — a HARD-delete check. Contact removal
// is SOFT (suppressed_at, the row stays), so recordExists was true, the button
// was offered on every contact revision, and pressing it always failed with
// "Contact changes can't be undone from history". These tests drive
// isUndoOffered and _undoRevision over the SAME rows, so the gate can't drift
// from the refusal it is supposed to predict — and the person case is the
// discriminator: without it, an isUndoOffered that returned false for
// everything would pass the contact assertions and disable Undo app-wide.
describe('isUndoOffered mirrors _undoRevision', () => {
  it('does not offer Undo for a contact revision — the same row _undoRevision refuses', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const c = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      tenantId, personId: p.id, type: 'EMAIL', rawValue: 'a@example.com', addedBy: userId,
    }))
    await withTenant(tenantId, (tx) => contactRepo.suppress(tx, c.id, userId))

    const rows = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const rev = rows.find((r) => r.recordId === c.id)
    expect(rev).toBeDefined()
    // The precondition that made the old gate wrong: the row is still there,
    // because suppression is soft. `!recordExists` alone would offer this.
    expect(rev!.recordExists).toBe(true)
    expect(isUndoOffered(rev!)).toBe(false)

    await expect(
      withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: rev!.id })),
    ).rejects.toThrow(/can't be undone from history/)
  })

  it('does offer Undo for an ordinary person revision, which then succeeds', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: 'x' }))

    const rows = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const rev = rows.find((r) => r.recordId === p.id)
    expect(rev).toBeDefined()
    expect(isUndoOffered(rev!)).toBe(true)

    await expect(
      withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: rev!.id })),
    ).resolves.toEqual({ undone: true })
  })

  it('does not offer Undo when the record is gone (the original gate, still enforced)', () => {
    expect(isUndoOffered({
      recordExists: false, tableName: 'person', redacted: false, takenDown: false,
    })).toBe(false)
  })
})

describe('_undoRevision (internal) — rejections', () => {
  it("a redacted contact_method revision can't be undone from history", async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const c = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      tenantId, personId: p.id, type: 'EMAIL', rawValue: 'a@example.com', addedBy: userId,
    }))
    await withTenant(tenantId, (tx) => contactRepo.update(tx, c.id, 'b@example.com', userId))

    const row = await adminQuery(`SELECT id FROM revision WHERE record_id = $1 LIMIT 1`, [c.id])
    const revisionId = row.rows[0].id

    await expect(
      withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId })),
    ).rejects.toThrow(/can't be undone from history/)
  })

  it('a field outside the per-table column whitelist reports "can\'t be undone automatically"', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    // merged_into_id is a real person column but deliberately not in the undo
    // whitelist — simulate a revision row on it directly (no repo writes it today).
    const row = await adminQuery(
      `INSERT INTO revision (tenant_id, table_name, record_id, field, old_value, new_value, changed_by)
       VALUES ($1, 'person', $2, 'merged_into_id', 'null', '"00000000-0000-0000-0000-000000000000"', $3)
       RETURNING id`,
      [tenantId, p.id, userId],
    )
    const revisionId = row.rows[0].id

    await expect(
      withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId })),
    ).rejects.toThrow(/can't be undone automatically/)
  })

  it('unknown revision id throws a not-found ActionError', async () => {
    await expect(
      withTenant(tenantId, (tx) => _undoRevision(ctx, tx, {
        revisionId: '00000000-0000-0000-0000-000000000000',
      })),
    ).rejects.toThrow(/not found/i)
  })
})

describe('_undoRevision (internal) — undo of an undo', () => {
  it('undoing an undo re-applies the original change — it is just another revision', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId, notes: 'orig' }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: 'changed' }))

    const revision1Id = await latestRevisionId(p.id, 'notes')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: revision1Id }))

    const afterUndo = await adminQuery(`SELECT notes FROM person WHERE id = $1`, [p.id])
    expect(afterUndo.rows[0].notes).toBe('orig')

    const revision2Id = await latestRevisionId(p.id, 'notes')
    expect(revision2Id).not.toBe(revision1Id)

    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: revision2Id }))

    const afterRedo = await adminQuery(`SELECT notes FROM person WHERE id = $1`, [p.id])
    expect(afterRedo.rows[0].notes).toBe('changed')
  })
})

describe('grouped date undo (Task 5 / audit-dataloss #4)', () => {
  it('undoing one date-field revision undoes all five together', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    // dateEnd is deliberately non-null on the pre-update row (a BETWEEN
    // date) so the re-parse below — which produces an EXACT date with
    // dateEnd back to null — actually changes all five columns; a
    // null-to-null dateEnd would otherwise not generate a revision at all
    // (recordRevisions skips no-op fields), silently making this a
    // four-column group instead of five.
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1850-01-01', dateEnd: '1860-12-31',
      dateText: 'between 1850 and 1860', createdBy: userId,
    }))

    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: e.id, date: { text: '11 May 1923' },
    }))

    // All five date-column revisions from that one re-parse share a single,
    // non-null group_id — never falling back to a timestamp heuristic
    // (they're written inside one transaction and share changed_at).
    const grouped = await adminQuery(
      `SELECT field, group_id FROM revision WHERE record_id = $1 AND field LIKE 'date_%'`, [e.id])
    expect(grouped.rows).toHaveLength(5)
    const groupIds = new Set(grouped.rows.map((r) => r.group_id))
    expect(groupIds.size).toBe(1)
    const [groupId] = [...groupIds]
    expect(groupId).not.toBeNull()

    // Undo via the date_text member specifically — proves the whole group
    // moves regardless of which member's revisionId the caller happened to
    // click in the History UI.
    const dateTextRev = await adminQuery(
      `SELECT id FROM revision WHERE record_id = $1 AND field = 'date_text' AND group_id = $2`,
      [e.id, groupId],
    )
    expect(dateTextRev.rowCount).toBe(1)

    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: dateTextRev.rows[0].id }))

    const after = await adminQuery(
      `SELECT date_qualifier, date_precision, date_start, date_end, date_text FROM event WHERE id = $1`,
      [e.id],
    )
    expect(after.rows[0]).toMatchObject({
      date_qualifier: 'BETWEEN', date_precision: 'YEAR', date_text: 'between 1850 and 1860',
    })
    expect((after.rows[0].date_start as Date).toISOString()).toMatch(/^1850-01-01/)
    expect((after.rows[0].date_end as Date).toISOString()).toMatch(/^1860-12-31/)

    // The undo itself is recorded as one grouped batch too (a fresh
    // group_id, not the original) — undoing any one of ITS five rows must
    // also move the whole batch, recursively preserving the invariant.
    const undoRows = await adminQuery(
      `SELECT field, group_id, reason FROM revision WHERE record_id = $1 AND field LIKE 'date_%' AND reason = $2`,
      [e.id, `undo:${dateTextRev.rows[0].id}`],
    )
    expect(undoRows.rows).toHaveLength(5)
    const undoGroupIds = new Set(undoRows.rows.map((r) => r.group_id))
    expect(undoGroupIds.size).toBe(1)
    expect([...undoGroupIds][0]).not.toBe(groupId)
  })

  it('a non-grouped revision (group_id IS NULL) still undoes exactly one field', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE',
      description: 'orig', dateText: 'unchanged', createdBy: userId,
    }))

    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, { eventId: e.id, description: 'changed' }))

    const rev = await adminQuery(
      `SELECT id, group_id FROM revision WHERE record_id = $1 AND field = 'description'`, [e.id])
    expect(rev.rowCount).toBe(1)
    expect(rev.rows[0].group_id).toBeNull()

    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: rev.rows[0].id }))

    const after = await adminQuery(`SELECT description, date_text FROM event WHERE id = $1`, [e.id])
    expect(after.rows[0].description).toBe('orig')
    expect(after.rows[0].date_text).toBe('unchanged') // untouched — not grouped with anything
  })

  it('a date update alongside an unrelated field only groups the date columns', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE', description: 'orig',
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1850-01-01', dateEnd: '1860-12-31',
      dateText: 'between 1850 and 1860', createdBy: userId,
    }))

    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: e.id, date: { text: '11 May 1923' }, description: 'changed',
    }))

    const rows = await adminQuery(`SELECT field, group_id FROM revision WHERE record_id = $1`, [e.id])
    const descriptionRow = rows.rows.find((r) => r.field === 'description')
    const dateRows = rows.rows.filter((r) => (r.field as string).startsWith('date_'))
    expect(descriptionRow.group_id).toBeNull()
    expect(dateRows).toHaveLength(5)
    expect(dateRows.every((r) => r.group_id !== null)).toBe(true)
  })

  it('refuses the whole group when any one member has changed since (staleness applies per-member)', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01', dateText: 'abt 1850',
      createdBy: userId,
    }))
    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: e.id, date: { text: '11 May 1923' },
    }))

    const dateTextRev = await adminQuery(
      `SELECT id FROM revision WHERE record_id = $1 AND field = 'date_text' ORDER BY changed_at DESC LIMIT 1`,
      [e.id],
    )

    // Independently change date_qualifier (an ungrouped write — no groupId
    // passed) so that column's live value no longer matches the group's
    // recorded newValue snapshot.
    await withTenant(tenantId, (tx) => eventRepo.update(tx, e.id, { dateQualifier: 'BEFORE' }, userId))

    await expect(
      withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: dateTextRev.rows[0].id })),
    ).rejects.toThrow(/changed since that edit/i)

    // Refused as a whole — nothing in the group was rolled back.
    const after = await adminQuery(
      `SELECT date_qualifier, date_text FROM event WHERE id = $1`, [e.id])
    expect(after.rows[0]).toMatchObject({ date_qualifier: 'BEFORE', date_text: '11 May 1923' })
  })
})

// C1 (final whole-branch review). revision.old_value/new_value are jsonb.
// node-pg already parses jsonb; drizzle's built-in jsonb() column parsed the
// result a SECOND time, so a stored JSON string whose contents are also
// valid JSON came back as the wrong type — '1991' as the number 1991. The
// staleness guard compares the live column to new_value with strict
// JSON.stringify equality, so undo was permanently refused (with the false
// message "This has changed since that edit") for the single most common
// date form in genealogy. Fixed at the column definition (schema.ts's
// jsonbValue customType), not at the comparison.
//
// The whole existing suite missed this because every fixture value
// ('11 May 1923', 'abt 1850', 'changed', '007') is NOT valid JSON, so the
// second parse threw and drizzle's catch handed the string back untouched.
// These cases deliberately use values that ARE valid JSON.
describe('jsonb round-trip: values that are themselves valid JSON (C1)', () => {
  const jsonLookalikes = ['1991', 'true', 'null', '0.5'] as const

  it.each(jsonLookalikes)(
    'stores and reads back person.notes = %j as a string, not a parsed JSON value',
    async (notes) => {
      const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
      await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes }))

      const revs = await withTenant(tenantId, (tx) => listRevisionsFor(tx, 'person', p.id))
      const rev = revs.find((r) => r.field === 'notes')
      expect(rev).toBeDefined()
      // `toBe`, not `toEqual`/truthiness: 1991 == '1991' loosely and
      // toEqual(1991) would pass on the number. The type is the bug.
      expect(rev!.newValue).toBe(notes)
      expect(typeof rev!.newValue).toBe('string')
    },
  )

  it('control: a numeric string with leading zeros was never affected', async () => {
    // '007' is not valid JSON (leading zeros are illegal), so JSON.parse threw
    // and the old double-parse returned it unchanged. Pinned so the fix is
    // shown to preserve the path that already worked, and so this case is
    // never mistaken for coverage of the one that didn't.
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: '007' }))

    const revs = await withTenant(tenantId, (tx) => listRevisionsFor(tx, 'person', p.id))
    expect(revs.find((r) => r.field === 'notes')!.newValue).toBe('007')
  })

  it('undo-of-undo round-trips through a numeric-looking notes value', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: '1991' }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: 'later note' }))

    const r1 = await latestRevisionId(p.id, 'notes')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: r1 }))
    const back = await adminQuery(`SELECT notes FROM person WHERE id = $1`, [p.id])
    expect(back.rows[0].notes).toBe('1991')

    // The undo wrote its own revision with new_value '1991'. Undoing THAT is
    // where the double parse bit: the recorded new_value came back as the
    // number 1991 and never matched the live text column.
    const r2 = await latestRevisionId(p.id, 'notes')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: r2 }))
    const redone = await adminQuery(`SELECT notes FROM person WHERE id = $1`, [p.id])
    expect(redone.rows[0].notes).toBe('later note')
  })

  it('a bare-year date edit can be undone as a group (the headline C1 case)', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1990-03-12',
      dateText: '12 March 1990', createdBy: userId,
    }))

    // '1991' -> EXACT / YEAR / 1991-01-01, and date_text '1991' — a JSON
    // number once round-tripped through the old column definition.
    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: e.id, date: { text: '1991' },
    }))

    const dateTextRev = await adminQuery(
      `SELECT id, new_value FROM revision WHERE record_id = $1 AND field = 'date_text'
       ORDER BY changed_at DESC LIMIT 1`, [e.id],
    )
    expect(dateTextRev.rowCount).toBe(1)

    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId: dateTextRev.rows[0].id }))

    const after = await adminQuery(
      `SELECT date_precision, date_text FROM event WHERE id = $1`, [e.id])
    expect(after.rows[0]).toMatchObject({ date_precision: 'DAY', date_text: '12 March 1990' })
  })
})

describe('listRevisionsFor', () => {
  it('returns every revision for a record, newest first', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId, notes: 'a' }))
    await withTenant(tenantId, (tx) => personRepo.update(tx, p.id, { notes: 'b' }, userId))
    await withTenant(tenantId, (tx) => personRepo.update(tx, p.id, { notes: 'c' }, userId))

    const revs = await withTenant(tenantId, (tx) => listRevisionsFor(tx, 'person', p.id))
    expect(revs.map((r) => r.newValue)).toEqual(['c', 'b'])
  })
})

describe('listRecentRevisions', () => {
  it('summarizes a plain field change with a human label, using (empty) for null', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: 'first note' }))

    const revs = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const rev = revs.find((r) => r.recordId === p.id && r.field === 'notes')
    expect(rev?.summary).toBe('Notes: (empty) → first note')
  })

  // Rows written before optional blank text was normalized to null still hold
  // '' , which rendered as nothing at all: "Details: → (empty)". Empty is empty
  // however it was stored.
  it('renders an empty-string value as (empty), not as a blank gap', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => personRepo.update(tx, p.id, { notes: '' }, userId))

    const revs = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const rev = revs.find((r) => r.recordId === p.id && r.field === 'notes')
    expect(rev?.summary).toBe('Notes: (empty) → (empty)')
  })

  // The feed is read by relatives, not by whoever wrote the schema — snake_case
  // column names leaking into it was the complaint. Every whitelisted column
  // needs a label, and an unmapped one must still degrade to something readable
  // rather than exposing the raw identifier.
  it('labels every field a user can actually change, and never shows snake_case', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, sex: 'F' }))

    const revs = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const rev = revs.find((r) => r.recordId === p.id && r.field === 'sex_at_birth')
    expect(rev?.summary).toBe('Sex at birth: U → F')
    expect(rev?.summary).not.toContain('sex_at_birth')
  })

  it('redacted rows summarize as "contact updated" with no values exposed', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const c = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      tenantId, personId: p.id, type: 'EMAIL', rawValue: 'a@example.com', addedBy: userId,
    }))
    await withTenant(tenantId, (tx) => contactRepo.update(tx, c.id, 'b@example.com', userId))

    const revs = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const rev = revs.find((r) => r.recordId === c.id)
    expect(rev?.summary).toBe('contact updated')
    expect(rev?.oldValue).toBeNull()
    expect(rev?.newValue).toBeNull()
  })

  it('joins changedBy to the app_user display name', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, { personId: p.id, notes: 'x' }))

    const revs = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const rev = revs.find((r) => r.recordId === p.id)
    expect(rev?.changedByName).toBe('Actor')
  })
})

describe('listPersonHistory', () => {
  it("surfaces revisions on the person's own row, their names, and their events — newest first", async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId, notes: 'a' }))
    const name = await withTenant(tenantId, (tx) => nameRepo.add(tx, {
      tenantId, personId: p.id, type: 'BIRTH', given: 'First', isPreferred: false, createdBy: userId,
    }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', createdBy: userId,
    }))

    await withTenant(tenantId, (tx) => personRepo.update(tx, p.id, { notes: 'b' }, userId))
    await withTenant(tenantId, (tx) => _setPreferredName(ctx, tx, { nameId: name.id }))
    await withTenant(tenantId, (tx) => eventRepo.update(tx, e.id, { description: 'changed' }, userId))

    const history = await withTenant(
      tenantId, (tx) => listPersonHistory(tx, [p.id, name.id, e.id]),
    )
    const fields = history.map((r) => `${r.tableName}.${r.field}`)
    expect(fields).toContain('person.notes')
    expect(fields).toContain('person_name.is_preferred')
    expect(fields).toContain('event.description')
    // newest first
    const changedAts = history.map((r) => r.changedAt.getTime())
    expect(changedAts).toEqual([...changedAts].sort((a, b) => b - a))
  })

  it("excludes another person's revisions — scoping is the point", async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId, notes: 'x' }))
    const other = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId, notes: 'y' }))
    await withTenant(tenantId, (tx) => personRepo.update(tx, p.id, { notes: 'x2' }, userId))
    await withTenant(tenantId, (tx) => personRepo.update(tx, other.id, { notes: 'y2' }, userId))

    const history = await withTenant(tenantId, (tx) => listPersonHistory(tx, [p.id]))
    expect(history.every((r) => r.recordId === p.id)).toBe(true)
    expect(history.some((r) => r.recordId === other.id)).toBe(false)
  })

  it('returns an empty array for an empty id list, without querying', async () => {
    const history = await withTenant(tenantId, (tx) => listPersonHistory(tx, []))
    expect(history).toEqual([])
  })
})

// A hard delete — an admin reset, an importer clearing up — leaves the history
// entry behind with nothing to act on. Undo would fail with a generic error, so
// the feed needs to know not to offer it. A SOFT delete keeps its row and stays
// undoable, which is the distinction this pins.
describe('listRecentRevisions: whether the record still exists', () => {
  it('reports a live record as present', async () => {
    const personId = await withTenant(tenantId, async (tx) =>
      (await personRepo.create(tx, { createdBy: userId, tenantId: tenantId, sexAtBirth: 'U' })).id)
    await withTenant(tenantId, (tx) =>
      personRepo.update(tx, personId, { sexAtBirth: 'F' }, ctx.user.id))

    const rows = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const mine = rows.filter((r) => r.recordId === personId)
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((r) => r.recordExists)).toBe(true)
  })

  it('still reports present after a SOFT delete, which is undoable', async () => {
    const personId = await withTenant(tenantId, async (tx) =>
      (await personRepo.create(tx, { createdBy: userId, tenantId: tenantId, sexAtBirth: 'U' })).id)
    await withTenant(tenantId, (tx) =>
      personRepo.softDelete(tx, personId, ctx.user.id))

    const rows = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const mine = rows.filter((r) => r.recordId === personId)
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((r) => r.recordExists)).toBe(true)
  })

  it('reports absent once the row is really gone', async () => {
    const personId = await withTenant(tenantId, async (tx) =>
      (await personRepo.create(tx, { createdBy: userId, tenantId: tenantId, sexAtBirth: 'U' })).id)
    await withTenant(tenantId, (tx) =>
      personRepo.update(tx, personId, { sexAtBirth: 'F' }, ctx.user.id))
    // The revision log is append-only, so the history outlives the record.
    await adminQuery(`DELETE FROM person WHERE id = $1`, [personId])

    const rows = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const mine = rows.filter((r) => r.recordId === personId)
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((r) => r.recordExists)).toBe(false)
  })
})

// I-fix 3 (final whole-branch review). event.is_uncertain arrived on this
// branch (migration 0010) and the Info tab's edit form always sends it, so
// _updateEvent always folds it into the patch and eventRepo.update records it
// as a lone ungrouped revision. It was missing from WHITELIST.event — and
// /app/activity puts an enabled Undo button on every revision — so ticking
// "Not certain about this" on any fact produced a row whose Undo could only
// ever hard-error. Exactly the failure the marital-status case above
// memorializes, one branch later.
describe('the fact uncertainty flag is undoable (whitelisted)', () => {
  async function uncertainEvent() {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const e = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', createdBy: userId,
    }))
    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: e.id, isUncertain: true,
    }))
    return e
  }

  it('undoing the tick restores the previous value', async () => {
    const e = await uncertainEvent()
    const before = await adminQuery(`SELECT is_uncertain FROM event WHERE id = $1`, [e.id])
    expect(before.rows[0].is_uncertain).toBe(true)

    const revisionId = await latestRevisionId(e.id, 'is_uncertain')
    await withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))

    const after = await adminQuery(`SELECT is_uncertain FROM event WHERE id = $1`, [e.id])
    expect(after.rows[0].is_uncertain).toBe(false)

    // Recorded as an ordinary append-only undo revision, like every other field.
    const undoRev = await adminQuery(
      `SELECT reason FROM revision WHERE id = $1`,
      [await latestRevisionId(e.id, 'is_uncertain')])
    expect(undoRev.rows[0].reason).toBe(`undo:${revisionId}`)
  })

  it('reads as "Not certain", never as a snake_case column name', async () => {
    const e = await uncertainEvent()
    const revs = await withTenant(tenantId, (tx) => listPersonHistory(tx, [e.id]))
    const rev = revs.find((r) => r.field === 'is_uncertain')
    expect(rev?.summary).toBe('Not certain: false → true')
    expect(rev?.summary).not.toContain('is_uncertain')
  })
})

// The claim FIELD_LABELS' header makes — "covers everything reachable" — was
// false the moment migration 0010 landed, and nothing caught it because a
// missing label degrades silently to a title-cased column name. Every
// whitelisted column is by definition reachable: an undo can move it, so the
// Activity feed can render it.
describe('every undoable column has a human label', () => {
  it('leaves no whitelisted field to the snake_case fallback', () => {
    const unlabelled: string[] = []
    for (const columns of Object.values(WHITELIST)) {
      for (const field of Object.keys(columns)) {
        if (!(field in FIELD_LABELS)) unlabelled.push(field)
      }
    }
    expect(unlabelled).toEqual([])
  })
})
