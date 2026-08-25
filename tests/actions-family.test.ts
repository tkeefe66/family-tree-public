import { describe, it, expect, beforeEach } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { personRepo, unionRepo, nameRepo } from '@/lib/db/repos'
import { getPersonBundle, getFocusBundle } from '@/lib/db/queries/profile'
import { ancestorsOf } from '@/lib/db/queries/traversal'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { wrapAction, type MemberCtx } from '@/lib/actions/context'
import {
  _addSpouse, _addChild, _addChildToPerson, _addParent, _addSibling, _endUnion,
} from '@/lib/actions/family'
import { _takedownPerson } from '@/lib/actions/takedown'
import { adminQuery, resetDomainTables } from './helpers/db'
import { seedTenantWithCurator, seedUnion, seedPerson } from './helpers/fixtures'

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
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, userId],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

describe('_addSpouse (internal)', () => {
  it('creates a union with partnerA=personId and a brand-new partnerB', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.liam,
      spouse: { given: 'Priya', surname: 'Nair', sex: 'F' },
      unionType: 'MARRIAGE',
    }))
    expect(out.unionId).toBeTruthy()
    expect(out.spouseId).toBeTruthy()

    const row = await adminQuery(
      `SELECT partner_a_id, partner_b_id, type FROM family_union WHERE id = $1`, [out.unionId])
    expect(row.rows[0]).toMatchObject({
      partner_a_id: fixture.people.liam, partner_b_id: out.spouseId, type: 'MARRIAGE',
    })

    const name = await adminQuery(`SELECT given, surname FROM person_name WHERE person_id = $1`, [out.spouseId])
    expect(name.rows[0]).toMatchObject({ given: 'Priya', surname: 'Nair' })
  })

  it('accepts an existing person as the spouse', async () => {
    const spouseSeed = await withTenant(fixture.tenantId, (tx) => personRepo.create(tx, {
      createdBy: userId,
      tenantId: fixture.tenantId, sexAtBirth: 'M',
    }))
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.kate,
      spouse: { existingId: spouseSeed.id },
    }))
    expect(out.spouseId).toBe(spouseSeed.id)
    const row = await adminQuery(`SELECT partner_b_id FROM family_union WHERE id = $1`, [out.unionId])
    expect(row.rows[0].partner_b_id).toBe(spouseSeed.id)
  })

  it("rejects a spouse that resolves to personId itself — 'own spouse', no union lands", async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.liam,
      spouse: { existingId: fixture.people.liam },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe("A person can't be their own spouse.")

    const unions = await adminQuery(`SELECT 1 FROM family_union WHERE partner_a_id = $1`, [fixture.people.liam])
    expect(unions.rowCount).toBe(1) // only the pre-existing liamEmma union from the fixture
  })

  it("rejects a personId belonging to another tenant — 'not found', no union lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family', 'other-family') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: otherPerson.id,
      spouse: { given: 'Intruder', sex: 'U' },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const unions = await adminQuery(`SELECT 1 FROM family_union WHERE partner_a_id = $1`, [otherPerson.id])
    expect(unions.rowCount).toBe(0)
  })

  it("rejects a spouse.existingId belonging to another tenant — 'not found', no union lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family 2', 'other-family-2') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.liam,
      spouse: { existingId: otherPerson.id },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const unions = await adminQuery(
      `SELECT 1 FROM family_union WHERE partner_a_id = $1 OR partner_b_id = $1`, [otherPerson.id])
    expect(unions.rowCount).toBe(0)
  })
})

describe('_addSpouse: adopting a single-parent union', () => {
  // The reported case. josephLine is (Joseph + nobody) with Liam as its child:
  // exactly what "add a parent, then give that parent a spouse" leaves behind.

  it('fills the empty slot instead of creating a second union', async () => {
    const before = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE tenant_id = $1`, [fixture.tenantId])

    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Bridie', surname: 'Ryan', sex: 'F' },
      unionType: 'MARRIAGE',
      alsoParentOf: { unionId: fixture.unions.josephLine, relationship: 'STEP' },
    }))

    // The adopted union IS the relationship — not a second row beside it.
    expect(out.unionId).toBe(fixture.unions.josephLine)
    const after = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE tenant_id = $1`, [fixture.tenantId])
    expect(after.rows[0].n).toBe(before.rows[0].n)

    const row = await adminQuery(
      `SELECT partner_a_id, partner_b_id, type FROM family_union WHERE id = $1`,
      [fixture.unions.josephLine])
    expect(row.rows[0]).toMatchObject({
      partner_a_id: fixture.people.joseph, partner_b_id: out.spouseId, type: 'MARRIAGE',
    })
  })

  it('records the chosen relationship on the slot it filled, not the other one', async () => {
    await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Bridie', sex: 'F' },
      alsoParentOf: { unionId: fixture.unions.josephLine, relationship: 'STEP' },
    }))
    const link = await adminQuery(
      `SELECT relationship_to_parent_a, relationship_to_parent_b
         FROM child_link WHERE union_id = $1 AND person_id = $2`,
      [fixture.unions.josephLine, fixture.people.liam])
    // Joseph is slot A and was already BIOLOGICAL; the spouse filled slot B.
    expect(link.rows[0]).toMatchObject({
      relationship_to_parent_a: 'BIOLOGICAL', relationship_to_parent_b: 'STEP',
    })
  })

  it('puts the wedding on the adopted union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Bridie', sex: 'F' },
      unionType: 'MARRIAGE',
      marriedOn: { text: '1971' },
      alsoParentOf: { unionId: fixture.unions.josephLine, relationship: 'STEP' },
    }))
    const ev = await adminQuery(
      `SELECT subject_id FROM event
        WHERE subject_type = 'UNION' AND type = 'MARRIAGE' AND deleted_at IS NULL
          AND subject_id = $1`, [out.unionId])
    expect(ev.rows).toHaveLength(1)
  })

  // End to end: this is the shape the reporter actually saw go wrong.
  it('the child then reads back with BOTH parents in one union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Bridie', sex: 'F' },
      alsoParentOf: { unionId: fixture.unions.josephLine, relationship: 'STEP' },
    }))
    const bundle = await withTenant(fixture.tenantId,
      (tx) => getFocusBundle(tx, fixture.people.liam))
    const parentUnions = bundle!.graph.parentUnions
    expect(parentUnions).toHaveLength(1)
    expect(new Set([parentUnions[0].partnerAId, parentUnions[0].partnerBId]))
      .toEqual(new Set([fixture.people.joseph, out.spouseId]))
  })

  it('refuses a union that already has two partners, writing nothing', async () => {
    const before = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE tenant_id = $1`, [fixture.tenantId])
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.ellen,
      spouse: { given: 'Nobody', sex: 'U' },
      alsoParentOf: { unionId: fixture.unions.ellenGeorge, relationship: 'STEP' },
    })))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      // Task 8c (§3.7): reworded from "That family already has two parents
      // recorded" to the constraint ("can hold at most two") — see family.ts.
      expect(result.error).toMatch(/can hold at most two partners/i)
    }
    const after = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE tenant_id = $1`, [fixture.tenantId])
    expect(after.rows[0].n).toBe(before.rows[0].n)
  })

  it('refuses a union the person is not in', async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.liam,
      spouse: { given: 'Nobody', sex: 'U' },
      alsoParentOf: { unionId: fixture.unions.josephLine, relationship: 'STEP' },
    })))
    expect(result.ok).toBe(false)
  })

  it('refuses an open-slot union with no children — there is no parenthood to assert', async () => {
    const emptyId = await withTenant(fixture.tenantId, async (tx) => (await unionRepo.create(tx, {
      createdBy: userId,
      tenantId: fixture.tenantId, partnerAId: fixture.people.kate, partnerBId: null, type: 'UNKNOWN',
    })).id)
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.kate,
      spouse: { given: 'Nobody', sex: 'U' },
      alsoParentOf: { unionId: emptyId, relationship: 'STEP' },
    })))
    expect(result.ok).toBe(false)
  })

  it("refuses when the spouse is already the child's descendant — no cycle", async () => {
    // Liam is Joseph's child on josephLine. Making Liam the second partner of
    // that same union would make him his own parent.
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { existingId: fixture.people.liam },
      alsoParentOf: { unionId: fixture.unions.josephLine, relationship: 'STEP' },
    })))
    expect(result.ok).toBe(false)
  })
})

describe('_addSpouse: refusing a couple recorded twice', () => {
  it('refuses a spouse already recorded as this person\'s partner', async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.liam,
      spouse: { existingId: fixture.people.emma },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) return
    // Task 8c (§3.7): reworded from "already recorded as this person's
    // partner" to state the rule ("can only be recorded ... once") rather
    // than assert a specific relationship is on screen — see family.ts.
    expect(result.error).toMatch(/can only be recorded as partners once/i)
  })

  it('refuses in the other direction too — the slots are positional', async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.emma,
      spouse: { existingId: fixture.people.liam },
    })))
    expect(result.ok).toBe(false)
  })

  it('writes nothing when it refuses', async () => {
    const before = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE tenant_id = $1`, [fixture.tenantId])
    await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.liam, spouse: { existingId: fixture.people.emma },
    })))
    const after = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE tenant_id = $1`, [fixture.tenantId])
    expect(after.rows[0].n).toBe(before.rows[0].n)
  })

  it('still allows a second, different partner', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.liam,
      spouse: { given: 'Someone', sex: 'U' },
    }))
    expect(out.unionId).toBeTruthy()
  })
})

describe('_addChild (internal)', () => {
  it('adds a new child to Patrick⚭Nora, defaulting BIOLOGICAL/BIOLOGICAL, visible in the focus bundle', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addChild(ctx, tx, {
      unionId: fixture.unions.patrickNora,
      child: { given: 'Mary', surname: 'Sullivan', sex: 'F' },
    }))

    const link = await adminQuery(
      `SELECT relationship_to_parent_a, relationship_to_parent_b FROM child_link WHERE person_id = $1`,
      [out.childId])
    expect(link.rows[0]).toMatchObject({ relationship_to_parent_a: 'BIOLOGICAL', relationship_to_parent_b: 'BIOLOGICAL' })

    const bundle = await withTenant(fixture.tenantId, (tx) => getPersonBundle(tx, fixture.people.patrick))
    const union = bundle?.ownUnions.find((u) => u.union.id === fixture.unions.patrickNora)
    expect(union?.children.some((c) => c.card.id === out.childId)).toBe(true)
  })

  it('defaults relationshipToParentB to UNKNOWN for a single-parent union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addChild(ctx, tx, {
      unionId: fixture.unions.bridgetUnknown,
      child: { given: 'Second', surname: 'Walsh', sex: 'U' },
    }))
    const link = await adminQuery(
      `SELECT relationship_to_parent_a, relationship_to_parent_b FROM child_link WHERE person_id = $1`,
      [out.childId])
    expect(link.rows[0]).toMatchObject({ relationship_to_parent_a: 'BIOLOGICAL', relationship_to_parent_b: 'UNKNOWN' })
  })

  it('persists explicit per-parent relationships (ADOPTED)', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addChild(ctx, tx, {
      unionId: fixture.unions.liamEmma,
      child: { given: 'Foster', surname: 'Sullivan', sex: 'M' },
      relationshipToParentA: 'ADOPTED',
      relationshipToParentB: 'ADOPTED',
    }))
    const link = await adminQuery(
      `SELECT relationship_to_parent_a, relationship_to_parent_b FROM child_link WHERE person_id = $1`,
      [out.childId])
    expect(link.rows[0]).toMatchObject({ relationship_to_parent_a: 'ADOPTED', relationship_to_parent_b: 'ADOPTED' })
  })

  it('defaults symmetrically when partnerA (not partnerB) is the open slot', async () => {
    const reversed = await withTenant(fixture.tenantId, (tx) => unionRepo.create(tx, {
      createdBy: userId,
      tenantId: fixture.tenantId, partnerAId: null, partnerBId: fixture.people.kate, type: 'UNKNOWN',
    }))
    const out = await withTenant(fixture.tenantId, (tx) => _addChild(ctx, tx, {
      unionId: reversed.id,
      child: { given: 'Reversed', surname: 'Byrne', sex: 'U' },
    }))
    const link = await adminQuery(
      `SELECT relationship_to_parent_a, relationship_to_parent_b FROM child_link WHERE person_id = $1`,
      [out.childId])
    expect(link.rows[0]).toMatchObject({ relationship_to_parent_a: 'UNKNOWN', relationship_to_parent_b: 'BIOLOGICAL' })
  })

  it("rejects a child that resolves to an existing partner of the union — 'parent in this family', nothing lands", async () => {
    const linksBefore = await adminQuery(`SELECT COUNT(*) FROM child_link WHERE union_id = $1`, [fixture.unions.patrickNora])

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addChild(ctx, tx, {
      unionId: fixture.unions.patrickNora,
      child: { existingId: fixture.people.patrick },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe('This person is a parent in this family.')

    const linksAfter = await adminQuery(`SELECT COUNT(*) FROM child_link WHERE union_id = $1`, [fixture.unions.patrickNora])
    expect(linksAfter.rows[0].count).toBe(linksBefore.rows[0].count)
  })

  it("rejects a unionId belonging to another tenant — 'not found', nothing lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family 3', 'other-family-3') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherUnion = await withTenant(otherTenantId, (tx) => unionRepo.create(tx, {
      createdBy: userId,
      tenantId: otherTenantId, partnerAId: null, partnerBId: null, type: 'UNKNOWN',
    }))

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addChild(ctx, tx, {
      unionId: otherUnion.id,
      child: { given: 'Intruder', sex: 'U' },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const links = await adminQuery(`SELECT 1 FROM child_link WHERE union_id = $1`, [otherUnion.id])
    expect(links.rowCount).toBe(0)
    const person = await adminQuery(
      `SELECT 1 FROM person_name WHERE given = 'Intruder'`)
    expect(person.rowCount).toBe(0)
  })

  it('checks the other partner of the union, not just the page person (audit-dag F1)', async () => {
    // Bridget has no ancestors at all (the fixture's other root alongside
    // Patrick) and has no spouse of her own yet — she stands in for the
    // audit's "X", whose own ancestor set is empty and so the picker (which
    // can only ever filter on the page's own person) offers no protection.
    // Joseph's mother is Margaret (thomasMargaret union) — Joseph stands in
    // for "Y", Margaret for "M". Marrying Bridget to Joseph, then adding
    // Margaret as a "child" of that brand-new union, tries to create the
    // edge Joseph -> Margaret on top of the existing Margaret -> Joseph
    // edge: exactly the audit's four-click repro, using only real fixture
    // people and the real actions (no direct data-layer tampering).
    await withTenant(fixture.tenantId, async (tx) => {
      const { unionId } = await _addSpouse(ctx, tx, {
        personId: fixture.people.bridget, spouse: { existingId: fixture.people.joseph },
      })
      await expect(
        _addChild(ctx, tx, { unionId, child: { existingId: fixture.people.margaret } }),
      ).rejects.toThrow(/own ancestor/i)

      const links = await adminQuery(
        `SELECT 1 FROM child_link WHERE union_id = $1 AND person_id = $2`,
        [unionId, fixture.people.margaret])
      expect(links.rowCount).toBe(0)
    })
  })

  it('rejects a relationship for a parent slot that is empty (audit-ui-guards #4)', async () => {
    // bridgetUnknown is a single-parent union: partnerA=Bridget, partnerB
    // null (Daniel's father was never recorded). Claiming a
    // relationshipToParentB here would silently attach a relationship label
    // to a parent slot that doesn't exist.
    await withTenant(fixture.tenantId, async (tx) => {
      await expect(
        _addChild(ctx, tx, {
          unionId: fixture.unions.bridgetUnknown,
          child: { given: 'New', surname: 'Walsh', sex: 'U' },
          relationshipToParentB: 'ADOPTED',
        }),
      ).rejects.toThrow(/second parent/i)

      const person = await adminQuery(`SELECT 1 FROM person_name WHERE given = 'New'`)
      expect(person.rowCount).toBe(0)
    })
  })

  it('rejects a relationship for parent A when that slot is the empty one', async () => {
    // Symmetric case: a union with partnerA null, partnerB filled.
    const reversed = await withTenant(fixture.tenantId, (tx) => unionRepo.create(tx, {
      createdBy: userId,
      tenantId: fixture.tenantId, partnerAId: null, partnerBId: fixture.people.kate, type: 'UNKNOWN',
    }))
    await withTenant(fixture.tenantId, async (tx) => {
      await expect(
        _addChild(ctx, tx, {
          unionId: reversed.id,
          child: { given: 'New2', surname: 'Byrne', sex: 'U' },
          relationshipToParentA: 'ADOPTED',
        }),
      ).rejects.toThrow(/first parent/i)
    })
  })
})

describe('_addChildToPerson (internal)', () => {
  it('with no otherParent, creates a single-parent union (partnerB null)', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.alice,
      child: { given: 'Bea', surname: 'Baker', sex: 'F' },
    }))
    const union = await adminQuery(
      `SELECT partner_a_id, partner_b_id FROM family_union WHERE id = $1`, [out.unionId])
    expect(union.rows[0]).toMatchObject({ partner_a_id: fixture.people.alice, partner_b_id: null })

    const link = await adminQuery(
      `SELECT relationship_to_parent_a, relationship_to_parent_b FROM child_link WHERE person_id = $1`,
      [out.childId])
    expect(link.rows[0]).toMatchObject({ relationship_to_parent_a: 'BIOLOGICAL', relationship_to_parent_b: 'UNKNOWN' })
  })

  it('reuses an existing single-parent union on a second call rather than creating another', async () => {
    const first = await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.alice,
      child: { given: 'Bea', surname: 'Baker', sex: 'F' },
    }))
    const second = await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.alice,
      child: { given: 'Cal', surname: 'Baker', sex: 'M' },
    }))
    expect(second.unionId).toBe(first.unionId)
  })

  it('with otherParent, finds-or-creates the union between the two and links a BIOLOGICAL/BIOLOGICAL child', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.george,
      otherParent: { existingId: fixture.people.alice },
      child: { given: 'Nell', surname: 'Baker', sex: 'F' },
    }))
    const union = await adminQuery(
      `SELECT partner_a_id, partner_b_id FROM family_union WHERE id = $1`, [out.unionId])
    expect([union.rows[0].partner_a_id, union.rows[0].partner_b_id].sort()).toEqual(
      [fixture.people.george, fixture.people.alice].sort(),
    )
    const link = await adminQuery(
      `SELECT relationship_to_parent_a, relationship_to_parent_b FROM child_link WHERE person_id = $1`,
      [out.childId])
    expect(link.rows[0]).toMatchObject({ relationship_to_parent_a: 'BIOLOGICAL', relationship_to_parent_b: 'BIOLOGICAL' })
  })

  it('matches an existing union between the two even when personId sits in partnerB (reversed order)', async () => {
    // Kate and Thomas have no existing union in the fixture — pick an
    // arbitrary unrelated pair so the reversed-order union we hand-create
    // here is unambiguously the only candidate match.
    const reversed = await withTenant(fixture.tenantId, (tx) => unionRepo.create(tx, {
      createdBy: userId,
      tenantId: fixture.tenantId, partnerAId: fixture.people.thomas, partnerBId: fixture.people.kate, type: 'MARRIAGE',
    }))
    const out = await withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.kate, // partnerB on `reversed`
      otherParent: { existingId: fixture.people.thomas }, // partnerA on `reversed`
      child: { given: 'Robin', surname: 'Byrne', sex: 'U' },
    }))
    expect(out.unionId).toBe(reversed.id)

    const unionCount = await adminQuery(
      `SELECT COUNT(*) FROM family_union WHERE
       (partner_a_id = $1 AND partner_b_id = $2) OR (partner_a_id = $2 AND partner_b_id = $1)`,
      [fixture.people.thomas, fixture.people.kate])
    expect(unionCount.rows[0].count).toBe('1') // no duplicate union created
  })

  // audit-dag F6, second instance (I2). T5 added the app-level guard to
  // _addParent and the family_union_distinct_partners CHECK to the DB, and
  // the CHECK does stop the bad row — but it surfaced as wrapAction's
  // catch-all "Something went wrong", from a raw 23514. The app-level guard
  // is what makes the rejection legible; the CHECK stays as the backstop.
  it("rejects an otherParent that IS personId — 'own co-parent', nothing lands", async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.alice,
      otherParent: { existingId: fixture.people.alice },
      child: { given: 'Impossible', surname: 'Baker', sex: 'U' },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    // Not the generic catch-all: that string is what a bare CHECK violation
    // produced, and is exactly what this guard exists to replace.
    expect(result.error).toBe("A person can't be their own co-parent.")

    const selfUnions = await adminQuery(
      `SELECT 1 FROM family_union WHERE partner_a_id = partner_b_id`)
    expect(selfUnions.rowCount).toBe(0)
    const child = await adminQuery(
      `SELECT 1 FROM person_name WHERE given = 'Impossible'`)
    expect(child.rowCount).toBe(0) // rejected before resolvePerson could create anyone
  })

  it("rejects a child that resolves to personId itself — 'own parent', nothing lands", async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.alice,
      child: { existingId: fixture.people.alice },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe("A person can't be their own parent.")

    const unions = await adminQuery(
      `SELECT 1 FROM family_union WHERE partner_a_id = $1 AND partner_b_id IS NULL`, [fixture.people.alice])
    expect(unions.rowCount).toBe(0)
  })

  it("rejects a child that resolves to otherParent — 'own parent', nothing lands", async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.george,
      otherParent: { existingId: fixture.people.alice },
      child: { existingId: fixture.people.alice },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe("A person can't be their own parent.")

    const unions = await adminQuery(
      `SELECT 1 FROM family_union WHERE
       (partner_a_id = $1 AND partner_b_id = $2) OR (partner_a_id = $2 AND partner_b_id = $1)`,
      [fixture.people.george, fixture.people.alice])
    expect(unions.rowCount).toBe(0)
  })

  it("rejects a personId belonging to another tenant — 'not found', nothing lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family 5', 'other-family-5') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: otherPerson.id,
      child: { given: 'Intruder', sex: 'U' },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const unions = await adminQuery(`SELECT 1 FROM family_union WHERE partner_a_id = $1`, [otherPerson.id])
    expect(unions.rowCount).toBe(0)
    const person = await adminQuery(`SELECT 1 FROM person_name WHERE given = 'Intruder'`)
    expect(person.rowCount).toBe(0)
  })

  it("rejects an otherParent.existingId belonging to another tenant — 'not found', nothing lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family 6', 'other-family-6') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.george,
      otherParent: { existingId: otherPerson.id },
      child: { given: 'Intruder', sex: 'U' },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const unions = await adminQuery(`SELECT 1 FROM family_union WHERE partner_b_id = $1`, [otherPerson.id])
    expect(unions.rowCount).toBe(0)
    const person = await adminQuery(`SELECT 1 FROM person_name WHERE given = 'Intruder'`)
    expect(person.rowCount).toBe(0)
  })

  it("rejects the no-otherParent fallback when personId already has a recorded union (audit-ui-guards #5)", async () => {
    // George already has a two-partner union (ellenGeorge). The only real
    // caller of this no-otherParent path is the add-relative route when the
    // page found zero unions for personId — a stripped/tampered `unionId`
    // form field reaches this exact fallback despite George having a union,
    // and used to silently scaffold a brand-new, unrelated single-parent
    // union instead of erroring.
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addChildToPerson(ctx, tx, {
      personId: fixture.people.george,
      child: { given: 'Stray', surname: 'Baker', sex: 'U' },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/family/i)

    const strayUnions = await adminQuery(
      `SELECT 1 FROM family_union WHERE partner_a_id = $1 AND partner_b_id IS NULL`, [fixture.people.george])
    expect(strayUnions.rowCount).toBe(0)
    const person = await adminQuery(`SELECT 1 FROM person_name WHERE given = 'Stray'`)
    expect(person.rowCount).toBe(0)
  })
})

describe('_addParent (internal)', () => {
  it("fills Bridget's union open partnerB slot for Daniel, recording a revision on partner_b_id", async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: fixture.people.daniel,
      parent: { given: 'Michael', surname: 'Walsh', sex: 'M' },
    }))
    expect(out.unionId).toBe(fixture.unions.bridgetUnknown)

    const union = await adminQuery(
      `SELECT partner_a_id, partner_b_id FROM family_union WHERE id = $1`, [fixture.unions.bridgetUnknown])
    expect(union.rows[0]).toMatchObject({ partner_a_id: fixture.people.bridget, partner_b_id: out.parentId })

    const revs = await adminQuery(
      `SELECT field, new_value FROM revision WHERE record_id = $1 AND table_name = 'family_union'`,
      [fixture.unions.bridgetUnknown])
    expect(revs.rows.map((r) => r.field)).toContain('partner_b_id')
  })

  it('creates a new union when the child has zero parent unions', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: fixture.people.patrick,
      parent: { given: 'Old', surname: 'Sullivan', sex: 'M' },
    }))
    const union = await adminQuery(
      `SELECT partner_a_id, partner_b_id FROM family_union WHERE id = $1`, [out.unionId])
    expect(union.rows[0]).toMatchObject({ partner_a_id: out.parentId, partner_b_id: null })

    const link = await adminQuery(
      `SELECT relationship_to_parent_a, relationship_to_parent_b FROM child_link
       WHERE union_id = $1 AND person_id = $2`, [out.unionId, fixture.people.patrick])
    expect(link.rows[0]).toMatchObject({ relationship_to_parent_a: 'BIOLOGICAL', relationship_to_parent_b: 'UNKNOWN' })
  })

  it('creates an additional scaffold union (relA UNKNOWN) when every existing parent union is full', async () => {
    // Joseph's only parent union (thomasMargaret) already has both slots filled.
    const out = await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: fixture.people.joseph,
      parent: { given: 'Steve', surname: 'Guardian', sex: 'M' },
    }))
    expect(out.unionId).not.toBe(fixture.unions.thomasMargaret)

    const union = await adminQuery(
      `SELECT partner_a_id, partner_b_id FROM family_union WHERE id = $1`, [out.unionId])
    expect(union.rows[0]).toMatchObject({ partner_a_id: out.parentId, partner_b_id: null })

    const link = await adminQuery(
      `SELECT relationship_to_parent_a FROM child_link WHERE union_id = $1 AND person_id = $2`,
      [out.unionId, fixture.people.joseph])
    expect(link.rows[0].relationship_to_parent_a).toBe('UNKNOWN')
  })

  it("rejects a parent that resolves to childId itself — 'own parent', nothing lands", async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: fixture.people.daniel,
      parent: { existingId: fixture.people.daniel },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe("A person can't be their own parent.")

    const union = await adminQuery(
      `SELECT partner_b_id FROM family_union WHERE id = $1`, [fixture.unions.bridgetUnknown])
    expect(union.rows[0].partner_b_id).toBeNull() // slot still open, untouched
  })

  it("rejects a childId belonging to another tenant — 'not found', nothing lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family 4', 'other-family-4') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: otherPerson.id,
      parent: { given: 'Intruder', sex: 'U' },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const links = await adminQuery(`SELECT 1 FROM child_link WHERE person_id = $1`, [otherPerson.id])
    expect(links.rowCount).toBe(0)
    const person = await adminQuery(`SELECT 1 FROM person_name WHERE given = 'Intruder'`)
    expect(person.rowCount).toBe(0)
  })

  it("rejects a parent that resolves to an existing descendant of childId — DAG guard, nothing lands", async () => {
    // Joseph descends from Patrick (Patrick -> James/Robert -> Thomas/
    // Margaret -> Joseph, per tests/traversal.test.ts). Patrick has zero
    // parent unions of his own (he's the fixture's root), so without the
    // guard this would happily create a fresh union with Joseph as
    // Patrick's "parent" — closing a cycle back through Joseph's own
    // ancestry to Patrick.
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: fixture.people.patrick,
      parent: { existingId: fixture.people.joseph },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe("That person is already a descendant — they can't also be a parent.")

    const links = await adminQuery(`SELECT 1 FROM child_link WHERE person_id = $1`, [fixture.people.patrick])
    expect(links.rowCount).toBe(0) // Patrick still has no parent union at all
    const unions = await adminQuery(
      `SELECT 1 FROM family_union WHERE partner_a_id = $1 OR partner_b_id = $1`, [fixture.people.joseph])
    expect(unions.rowCount).toBe(1) // only Joseph's pre-existing josephLine union as a partner — no new one created
  })

  it('allows an unrelated existing person as a parent (DAG guard does not over-reject)', async () => {
    // Sanity check alongside the guard above: an existing person who is
    // NOT a descendant of childId must still be accepted normally.
    const out = await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: fixture.people.daniel,
      parent: { existingId: fixture.people.alice },
    }))
    const union = await adminQuery(
      `SELECT partner_b_id FROM family_union WHERE id = $1`, [fixture.unions.bridgetUnknown])
    expect(union.rows[0].partner_b_id).toBe(fixture.people.alice)
    expect(out.parentId).toBe(fixture.people.alice)
  })

  it('refuses to fill a slot with the person already in the other slot (audit-dag F6)', async () => {
    // bridgetUnknown: partnerA=Bridget, partnerB=null, Daniel is the child.
    // Naming Bridget as Daniel's "other" parent would fill partnerB with the
    // same person already sitting in partnerA — a union where both slots
    // hold the same person, who then renders as their own spouse.
    await withTenant(fixture.tenantId, async (tx) => {
      await expect(
        _addParent(ctx, tx, { childId: fixture.people.daniel, parent: { existingId: fixture.people.bridget } }),
      ).rejects.toThrow(/already a parent/i)

      const u = await unionRepo.get(tx, fixture.unions.bridgetUnknown)
      expect(u?.partnerBId).toBeNull()
    })
  })

  it('guard sees through a soft-deleted intermediate', async () => {
    // Joseph -> Liam -> Mia is a single, unambiguous path (established in
    // tests/graph-guard.test.ts). traversal.ts's descendantsOf filters out
    // soft-deleted people mid-walk, so soft-deleting Liam severs the chain
    // entirely for that query and Mia would no longer appear as Joseph's
    // descendant — silently reopening the cycle hole undo can restore
    // (audit-dag F3). The Task 1 guard has no such filter.
    await withTenant(fixture.tenantId, async (tx) => {
      await tx.execute(sql`UPDATE person SET deleted_at = now() WHERE id = ${fixture.people.liam}`)
      await expect(
        _addParent(ctx, tx, { childId: fixture.people.joseph, parent: { existingId: fixture.people.mia } }),
      ).rejects.toThrow(/descendant/i)
    })
  })
})

describe('family_union_distinct_partners CHECK (fix round 1 — DB-level regression guard)', () => {
  // The app-level guard added above (_addParent) is not what makes the F6
  // invariant "unbreakable at the storage layer" — that's the migration's
  // CHECK constraint (drizzle/0003_graph_integrity.sql). Nothing above
  // fails if a future migration drops that constraint; these bypass the
  // action layer entirely with a direct adminQuery write, the same way
  // undo's applyFieldUpdate does, and assert Postgres itself refuses.
  it('rejects a direct INSERT that puts the same person in both partner slots (23514)', async () => {
    await expect(
      adminQuery(
        `INSERT INTO family_union (tenant_id, partner_a_id, partner_b_id, type) VALUES ($1, $2, $2, 'UNKNOWN')`,
        [fixture.tenantId, fixture.people.daniel],
      ),
    ).rejects.toMatchObject({ code: '23514' })
  })

  it("rejects a direct UPDATE that would make both slots the same person — undo's applyFieldUpdate's exact write shape (23514)", async () => {
    await expect(
      adminQuery(
        `UPDATE family_union SET partner_b_id = partner_a_id WHERE id = $1`,
        [fixture.unions.patrickNora],
      ),
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('still allows both slots NULL — regression guard against the brief\'s literal "IS DISTINCT FROM" predicate, which would wrongly reject this', async () => {
    const result = await adminQuery(
      `INSERT INTO family_union (tenant_id, partner_a_id, partner_b_id, type) VALUES ($1, NULL, NULL, 'UNKNOWN') RETURNING id`,
      [fixture.tenantId],
    )
    expect(result.rowCount).toBe(1)
  })
})

describe('_addSibling (internal)', () => {
  it("links a new sibling for Mia into Liam⚭Emma's union", async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSibling(ctx, tx, {
      personId: fixture.people.mia,
      sibling: { given: 'Noah', surname: 'Sullivan', sex: 'M' },
    }))
    expect(out.unionId).toBe(fixture.unions.liamEmma)

    const link = await adminQuery(
      `SELECT union_id, relationship_to_parent_a, relationship_to_parent_b FROM child_link WHERE person_id = $1`,
      [out.siblingId])
    expect(link.rows[0]).toMatchObject({
      union_id: fixture.unions.liamEmma, relationship_to_parent_a: 'BIOLOGICAL', relationship_to_parent_b: 'BIOLOGICAL',
    })
  })

  it("throws 'Add a parent first, then add siblings.' for a person with no parent union (Bridget)", async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSibling(ctx, tx, {
      personId: fixture.people.bridget,
      sibling: { given: 'Anyone', sex: 'U' },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe('Add a parent first, then add siblings.')
  })

  it("rejects a sibling that resolves to an existing ancestor of personId — DAG guard, nothing lands", async () => {
    // Patrick is an ancestor of Joseph (Patrick -> James/Robert ->
    // Thomas/Margaret -> Joseph, per tests/traversal.test.ts). Joseph has
    // a parent union (thomasMargaret), so without the guard this would
    // happily link Patrick as a new child of that union — making him both
    // an ancestor and (now) a sibling-generation child of his own
    // great-great-grandson's parents.
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSibling(ctx, tx, {
      personId: fixture.people.joseph,
      sibling: { existingId: fixture.people.patrick },
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe("That person is already an ancestor — they can't also be a sibling.")

    const links = await adminQuery(
      `SELECT 1 FROM child_link WHERE union_id = $1 AND person_id = $2`,
      [fixture.unions.thomasMargaret, fixture.people.patrick])
    expect(links.rowCount).toBe(0)
  })

  it('allows an unrelated existing person as a sibling (DAG guard does not over-reject)', async () => {
    // Sanity check alongside the guard above: an existing person who is
    // NOT an ancestor of personId must still be accepted normally.
    const out = await withTenant(fixture.tenantId, (tx) => _addSibling(ctx, tx, {
      personId: fixture.people.mia,
      sibling: { existingId: fixture.people.alice },
    }))
    expect(out.unionId).toBe(fixture.unions.liamEmma)
    // Alice already has one child_link row from her existing ellenGeorge
    // parent union in the base fixture — assert the NEW row on liamEmma
    // specifically, rather than assuming row order among the now-two rows.
    const link = await adminQuery(
      `SELECT 1 FROM child_link WHERE union_id = $1 AND person_id = $2`,
      [fixture.unions.liamEmma, fixture.people.alice])
    expect(link.rowCount).toBe(1)
  })

  it("rejects a personId belonging to another tenant — 'not found', nothing lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family 7', 'other-family-7') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSibling(ctx, tx, {
      personId: otherPerson.id,
      sibling: { given: 'Intruder', sex: 'U' },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const links = await adminQuery(`SELECT 1 FROM child_link cl JOIN person p ON p.id = cl.person_id
      WHERE p.id IN (SELECT person_id FROM person_name WHERE given = 'Intruder')`)
    expect(links.rowCount).toBe(0)
  })

  it("rejects a sibling.existingId belonging to another tenant — 'not found', nothing lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family 8', 'other-family-8') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSibling(ctx, tx, {
      personId: fixture.people.mia,
      sibling: { existingId: otherPerson.id },
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const links = await adminQuery(
      `SELECT 1 FROM child_link WHERE union_id = $1 AND person_id = $2`, [fixture.unions.liamEmma, otherPerson.id])
    expect(links.rowCount).toBe(0)
  })
})

describe('removed-person guards (audit-ui-guards #1, #2)', () => {
  it('rejects an existingId pointing at a removed person', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      await personRepo.softDelete(tx, fixture.people.alice, userId)
      await expect(
        _addSpouse(ctx, tx, {
          personId: fixture.people.joseph, spouse: { existingId: fixture.people.alice },
        }),
      ).rejects.toThrow(/removed/i)
    })
  })

  it('rejects adding a relative to a removed focus person', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      await personRepo.softDelete(tx, fixture.people.joseph, userId)
      await expect(
        _addSpouse(ctx, tx, {
          personId: fixture.people.joseph, spouse: { given: 'New', sex: 'U' },
        }),
      ).rejects.toThrow(/removed/i)
    })
  })
})

describe('cousin-marriage traversal safety', () => {
  it('wiring a spouse+child between Thomas/Margaret-line descendants does not loop ancestorsOf', async () => {
    // Mia already descends from both Thomas and Margaret (they married and
    // produced Joseph -> Liam -> Mia). Give Mia a brand-new spouse and a
    // child, then walk that child's ancestors — the recursive CTE's path
    // guard must terminate even though Thomas/Margaret already form a
    // diamond in the graph (two paths up to Patrick & Nora).
    const spouseOut = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.mia,
      spouse: { given: 'Owen', surname: 'Byrne', sex: 'M' },
      unionType: 'MARRIAGE',
    }))
    const childOut = await withTenant(fixture.tenantId, (tx) => _addChild(ctx, tx, {
      unionId: spouseOut.unionId,
      child: { given: 'Ivy', surname: 'Sullivan', sex: 'F' },
    }))

    const ancestors = await withTenant(fixture.tenantId, (tx) => ancestorsOf(tx, childOut.childId))
    const ids = ancestors.map((a) => a.id)
    expect(ids).toContain(fixture.people.mia)
    expect(ids).toContain(fixture.people.thomas)
    expect(ids).toContain(fixture.people.margaret)
    expect(ids).toContain(fixture.people.patrick)
    expect(ids).toContain(fixture.people.nora)
    // DISTINCT ON dedupes each ancestor to a single row even though
    // Patrick & Nora are reachable via two paths through the cousin marriage.
    expect(new Set(ids).size).toBe(ids.length)
  })
})

// The relation carries the intent, so the form no longer asks for a union type.
// "Add spouse" and "Add partner" are two words apart and unambiguous, whereas a
// select below the name fields was a question people skipped — leaving a
// marriage recorded as UNKNOWN, which the profile reads as no marriage at all.
describe('_addSpouse: the relation decides the union type', () => {
  it('records a MARRIAGE when the spouse route asks for one', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.kate,
      spouse: { given: 'Aoife', sex: 'F' },
      unionType: 'MARRIAGE',
    }))
    const row = await adminQuery(`SELECT type FROM family_union WHERE id = $1`, [out.unionId])
    expect(row.rows[0].type).toBe('MARRIAGE')
  })

  it('records a PARTNERSHIP when the partner route asks for one', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.kate,
      spouse: { given: 'Aoife', sex: 'F' },
      unionType: 'PARTNERSHIP',
    }))
    const row = await adminQuery(`SELECT type FROM family_union WHERE id = $1`, [out.unionId])
    expect(row.rows[0].type).toBe('PARTNERSHIP')
  })

  // The partner form renders no wedding fields, so this combination cannot be
  // reached from it — but the rule is the app's, not the form's.
  it('still refuses a wedding date on a partnership', async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.kate,
      spouse: { given: 'Aoife', sex: 'F' },
      unionType: 'PARTNERSHIP',
      marriedOn: { text: '1998' },
    })))
    expect(result.ok).toBe(false)
  })

  it('carries a new partner’s middle and preferred names through', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.kate,
      spouse: { given: 'Aoife', middle: 'Máire', preferred: 'Eve', surname: 'Byrne', sex: 'F' },
      unionType: 'PARTNERSHIP',
    }))
    const rows = await adminQuery(
      `SELECT given, middle, surname, type, is_preferred FROM person_name
        WHERE person_id = $1 ORDER BY type`, [out.spouseId])
    expect(rows.rows).toHaveLength(2)
    expect(rows.rows.find((r) => r.type === 'BIRTH')).toMatchObject({
      given: 'Aoife', middle: 'Máire', is_preferred: false,
    })
    expect(rows.rows.find((r) => r.type === 'NICKNAME')).toMatchObject({
      given: 'Eve', surname: 'Byrne', is_preferred: true,
    })
  })
})

// Adding a second spouse asks whether the first ended rather than refusing
// until it has. A genealogy record must hold a second marriage found before the
// first one's ending is known, and families with two concurrent spouses — so
// "both are current" never reaches _endUnion at all.
describe('_endUnion', () => {
  const statusOf = async (unionId: string) => {
    const b = await withTenant(fixture.tenantId, (tx) => getFocusBundle(tx, fixture.people.ellen))
    return b!.graph.focusUnions.find((u) => u.unionId === unionId)?.status
  }

  it('separated marks it no longer current, and nothing more', async () => {
    await withTenant(fixture.tenantId, (tx) => _endUnion(ctx, tx, {
      unionId: fixture.unions.ellenGeorge, reason: 'separated', survivorId: fixture.people.ellen,
    }))
    const row = await adminQuery(
      `SELECT is_current FROM family_union WHERE id = $1`, [fixture.unions.ellenGeorge])
    expect(row.rows[0].is_current).toBe(false)
    const div = await adminQuery(
      `SELECT count(*)::int AS n FROM event
        WHERE subject_id = $1 AND type = 'DIVORCE' AND deleted_at IS NULL`,
      [fixture.unions.ellenGeorge])
    expect(div.rows[0].n).toBe(0)
    expect(await statusOf(fixture.unions.ellenGeorge)).toBe('ENDED')
  })

  it('divorced records the event that makes the chart say so', async () => {
    await withTenant(fixture.tenantId, (tx) => _endUnion(ctx, tx, {
      unionId: fixture.unions.ellenGeorge, reason: 'divorced', survivorId: fixture.people.ellen,
    }))
    expect(await statusOf(fixture.unions.ellenGeorge)).toBe('DIVORCED')
  })

  // The side effect worth being deliberate about: it asserts a death for
  // somebody other than the person whose form this was.
  it('widowed records the partner’s death, not the survivor’s', async () => {
    await withTenant(fixture.tenantId, (tx) => _endUnion(ctx, tx, {
      unionId: fixture.unions.ellenGeorge, reason: 'widowed', survivorId: fixture.people.ellen,
    }))
    const george = await adminQuery(
      `SELECT count(*)::int AS n FROM event
        WHERE subject_id = $1 AND type = 'DEATH' AND deleted_at IS NULL`, [fixture.people.george])
    const ellen = await adminQuery(
      `SELECT count(*)::int AS n FROM event
        WHERE subject_id = $1 AND type = 'DEATH' AND deleted_at IS NULL`, [fixture.people.ellen])
    expect(george.rows[0].n).toBe(1)
    expect(ellen.rows[0].n).toBe(0)
    expect(await statusOf(fixture.unions.ellenGeorge)).toBe('WIDOWED')
  })

  it('does not write a second death for someone already recorded as dead', async () => {
    // Daniel already has a DEATH event in the fixture.
    await withTenant(fixture.tenantId, (tx) => _endUnion(ctx, tx, {
      unionId: fixture.unions.ellenDaniel, reason: 'widowed', survivorId: fixture.people.ellen,
    }))
    const rows = await adminQuery(
      `SELECT count(*)::int AS n FROM event
        WHERE subject_id = $1 AND type = 'DEATH' AND deleted_at IS NULL`, [fixture.people.daniel])
    expect(rows.rows[0].n).toBe(1)
  })

  it('refuses a union the person is not in, writing nothing', async () => {
    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _endUnion(ctx, tx, {
      unionId: fixture.unions.liamEmma, reason: 'divorced', survivorId: fixture.people.ellen,
    })))
    expect(result.ok).toBe(false)
    const row = await adminQuery(
      `SELECT is_current FROM family_union WHERE id = $1`, [fixture.unions.liamEmma])
    expect(row.rows[0].is_current).toBe(true)
  })
})

// Task 8c (§3.7): two write guards refuse against a slot the UI may show
// empty for a MEMBER (union/[id]/page.tsx has no role gate, and cardFor
// hides a taken-down partner from it — see Task 8). The owner's decision was
// a wording change only, not a behavior change: both refusals still fire
// exactly when they did before, they just state the RULE instead of
// asserting facts about who currently occupies a slot. This block uses its
// own seedTenantWithCurator/seedUnion fixtures (not the Sullivan fixture
// above) purely so each test controls exactly which person is taken down.
describe('_addSpouse write guards under a live takedown (Task 8c, §3.7)', () => {
  beforeEach(resetDomainTables)

  it('the open-slot refusal still fires when the occupied slot is a live takedown, and names no one', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId, otherPartnerId } = await seedUnion(tenantId, ctx.user.id)
    const childId = await seedPerson(tenantId, ctx.user.id, { given: 'Kid', surname: 'Occupant' })
    await withTenant(tenantId, async (tx) => {
      // Named so the assertion below is meaningful — seedUnion's people are
      // otherwise nameless, which would make "the message names no one" true
      // for a reason that has nothing to do with the guard.
      await nameRepo.add(tx, {
        createdBy: ctx.user.id, tenantId, personId: otherPartnerId, type: 'BIRTH',
        given: 'Hidden', surname: 'Occupant', isPreferred: true,
      })
      await unionRepo.addChild(tx, {
        createdBy: ctx.user.id, tenantId, unionId, personId: childId,
        relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
      })
    })
    // otherPartnerId is the occupant of the open slot this guard checks —
    // take THEM down, not a bystander, so this proves the exact case the
    // brief describes: adoptUnionAsSpouse reads union.partnerBId directly
    // and never calls requireLivePerson on the existing occupant.
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: otherPartnerId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const result = await wrapAction(() => withTenant(tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: partnerId,
      spouse: { given: 'Nobody', sex: 'U' },
      alsoParentOf: { unionId, relationship: 'STEP' },
    })))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toMatch(/can hold at most two partners/i)
      expect(result.error).not.toMatch(/hidden/i)
      expect(result.error).not.toMatch(/occupant/i)
    }
  })

  it('the duplicate-partner refusal still fires while an unrelated takedown is live in the tenant, and names no one', async () => {
    // Structural note (verified by reading requireLivePerson and _addSpouse):
    // this guard's own occupant can NEVER be a taken-down person, because
    // both input.personId and the resolved spouseId pass requireLivePerson
    // before findUnionBetween runs — a taken-down existingId is refused by
    // THAT check first (see the test below). So "still fires under a live
    // takedown" is covered here as: the guard behaves identically, and the
    // message names no one, in a tenant where some OTHER person is currently
    // taken down — proving the wording change did not depend on that.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { partnerId, otherPartnerId } = await seedUnion(tenantId, ctx.user.id)
    const bystanderId = await seedPerson(tenantId, ctx.user.id, { given: 'Bystander', surname: 'Person' })
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: bystanderId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const result = await wrapAction(() => withTenant(tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: partnerId,
      spouse: { existingId: otherPartnerId },
    })))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toMatch(/can only be recorded as partners once/i)
      expect(result.error).not.toMatch(/bystander/i)
    }
  })

  it('a taken-down existingId is refused by the liveness check before this guard is ever reached', async () => {
    // Documents the structural finding above with a real assertion: pick the
    // ALREADY-recorded partner back up as the spouse candidate after they've
    // been taken down. requireLivePerson (called from resolvePerson, before
    // findUnionBetween) refuses first, with its own pre-existing message —
    // not the "already recorded" guard's.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { partnerId, otherPartnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: otherPartnerId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const result = await wrapAction(() => withTenant(tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: partnerId,
      spouse: { existingId: otherPartnerId },
    })))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toMatch(/removed from the tree/i)
      expect(result.error).not.toMatch(/can only be recorded as partners once/i)
    }
  })
})
