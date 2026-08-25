import { and, eq, isNull, or } from 'drizzle-orm'
import { lockTenantGraph, type TenantTx } from '@/lib/db/tenant'
import { familyUnion, childLink, event } from '@/lib/db/schema'
import {
  unionRepo, eventRepo, placeRepo, type ChildLink, type FamilyUnion, type Event,
} from '@/lib/db/repos'
import { dateFieldsFor } from '@/lib/domain/date-display'
import { pickPreferred } from '@/lib/db/queries/profile'
import { assertNoCycleForEdge, assertNoCycleForUnionPartner } from './graph-guard'
import { assertMarriageAllowedOn } from './marriage-rule'
import { assertNoPartnerTakenDown } from './union-takedown'
import {
  ActionError, wrapAction, runInTenant, type ActionResult, type MemberCtx,
} from './context'
import {
  _createPerson, requireLivePerson, type DateInput, type CreatePersonInput,
} from './person'

// ---- NewOrExisting ----

/** Either a reference to an already-existing person, or the shape needed to
 * create one via the same path as createPersonAction (name + optional
 * birth). Every builder below resolves this through `resolvePerson`, which
 * is also where the tenant-scoped existence check for `existingId` lives —
 * see the STANDING SECURITY RULE note below. */
export type NewOrExisting =
  | { existingId: string }
  | {
      given: string; middle?: string; preferred?: string
      surname?: string; birthSurname?: string; sex: CreatePersonInput['sex']
      birth?: DateInput; birthPlaceText?: string
    }

// STANDING SECURITY RULE (T4 review): every action verifies ALL
// client-supplied ids (personId, unionId, existingId, childId, ...) through
// tenant-scoped reads BEFORE any insert/update — FK checks bypass RLS.
// resolvePerson is that check for the `existingId` half of NewOrExisting;
// each action below additionally re-checks its own direct id inputs before
// touching anything else — every PERSON id (personId / childId / an
// existingId) through requireLivePerson, which adds the removed-person
// refusal on top of the tenant-scoped read (see its header in person.ts),
// and every unionId through unionRepo.get.
//
// The add-relative picker already excludes removed people from its list
// (listPeople), but a devtools-edited existingId, or a bookmark to a
// since-removed focus person, reaches the action layer with no such filter
// unless every call site re-checks it.

async function resolvePerson(ctx: MemberCtx, tx: TenantTx, x: NewOrExisting): Promise<string> {
  if ('existingId' in x) {
    const person = await requireLivePerson(tx, x.existingId)
    return person.id
  }
  const { personId } = await _createPerson(ctx, tx, {
    given: x.given, middle: x.middle, preferred: x.preferred,
    surname: x.surname, birthSurname: x.birthSurname,
    sex: x.sex, birth: x.birth, birthPlaceText: x.birthPlaceText,
  })
  return personId
}

// Self-identity guards: a NewOrExisting shape can only collide with a
// caller-supplied id when it names an existingId — a brand-new person is
// always a fresh row, never a match. `identityIdOf` extracts that id (or
// null) *before* `resolvePerson` runs, so every guard below rejects without
// creating or touching anything: existingId never inserts a row, and a
// new-person NewOrExisting always returns null here (so the guard is a
// no-op and resolvePerson proceeds to create it normally).
function identityIdOf(x: NewOrExisting): string | null {
  return 'existingId' in x ? x.existingId : null
}

// The MARRIAGE-event rule used to be defined here. It now lives in
// ./marriage-rule so person.ts's _addEvent — a third writer of union MARRIAGE
// events — can call it without closing an import cycle (this file already
// imports from person.ts). The re-export that eased that move is gone: every
// caller imports from ./marriage-rule directly, and two paths to one rule with
// nothing choosing between them is how they drift apart.

// ---- shared union lookups (not on unionRepo: these are ad hoc, multi-
// condition reads specific to the builder flows below, not general repo
// vocabulary) ----

async function findUnionBetween(
  tx: TenantTx, tenantId: string, aId: string, bId: string,
): Promise<FamilyUnion | undefined> {
  const [row] = await tx.select().from(familyUnion).where(and(
    eq(familyUnion.tenantId, tenantId),
    isNull(familyUnion.deletedAt),
    or(
      and(eq(familyUnion.partnerAId, aId), eq(familyUnion.partnerBId, bId)),
      and(eq(familyUnion.partnerAId, bId), eq(familyUnion.partnerBId, aId)),
    ),
  ))
  return row
}

async function findSingleParentUnion(
  tx: TenantTx, tenantId: string, personId: string,
): Promise<FamilyUnion | undefined> {
  const [row] = await tx.select().from(familyUnion).where(and(
    eq(familyUnion.tenantId, tenantId),
    isNull(familyUnion.deletedAt),
    or(
      and(eq(familyUnion.partnerAId, personId), isNull(familyUnion.partnerBId)),
      and(eq(familyUnion.partnerBId, personId), isNull(familyUnion.partnerAId)),
    ),
  ))
  return row
}

/** All unions in which `personId` appears as a partner (either slot),
 * regardless of whether the other slot is filled. Used to distinguish
 * "this person genuinely has zero unions" from "a union exists but wasn't
 * named" (audit-ui-guards #5) — a different question from
 * findSingleParentUnion's "is there an open slot to reuse". */
async function findPartnerUnions(
  tx: TenantTx, tenantId: string, personId: string,
): Promise<FamilyUnion[]> {
  return tx.select().from(familyUnion).where(and(
    eq(familyUnion.tenantId, tenantId),
    isNull(familyUnion.deletedAt),
    or(eq(familyUnion.partnerAId, personId), eq(familyUnion.partnerBId, personId)),
  ))
}

/** All unions in which `personId` appears as a child, oldest first ("first
 * parent union" = earliest-created). */
async function findParentUnions(tx: TenantTx, personId: string): Promise<FamilyUnion[]> {
  const rows = await tx.select({ union: familyUnion })
    .from(childLink)
    .innerJoin(familyUnion, eq(childLink.unionId, familyUnion.id))
    .where(and(eq(childLink.personId, personId), isNull(familyUnion.deletedAt)))
    .orderBy(familyUnion.createdAt)
  return rows.map((r) => r.union)
}

// ---- endUnion ----

/** Why an existing relationship stopped being current.
 *
 * Only two of these are distinguishable in the model, and deliberately so:
 * DIVORCED needs a divorce event on the union, WIDOWED needs a death event on
 * the partner, and everything else is simply not current. 'separated' and
 * 'unknown' therefore both read as "Former partner" — which is exactly as much
 * as the record actually says. */
export type EndUnionReason = 'divorced' | 'widowed' | 'separated' | 'unknown'

export type EndUnionInput = {
  unionId: string
  reason: EndUnionReason
  /** The person adding a new relationship. Whoever else is in the union is the
   *  one 'widowed' is about — the person doing the remarrying is alive. */
  survivorId: string
}

/** Marks a relationship no longer current, recording why where the model can
 * hold it.
 *
 * Written for the moment someone adds a second spouse: the honest question
 * there is "did the first one end?", and refusing the second until they answer
 * would be a gate. A genealogy record has to hold a second marriage found
 * before the first one's ending is known — and families with two concurrent
 * spouses, which is why "no, both are current" stays a real answer that reaches
 * this function not at all. */
async function _endUnion(
  ctx: MemberCtx, tx: TenantTx, input: EndUnionInput,
): Promise<void> {
  await lockTenantGraph(tx, ctx.tenantId)

  const union = await unionRepo.get(tx, input.unionId)
  if (!union || union.deletedAt !== null) {
    throw new ActionError('That relationship no longer exists.')
  }

  // FINAL REVIEW, Critical — same guard, third door. This one writes a DEATH
  // event onto the OTHER partner ("widowed"), so on a union with a taken-down
  // partner it would assert, from the survivor's page, that the person who
  // asked to be off this tree is dead.
  await assertNoPartnerTakenDown(tx, union)

  const partners = [union.partnerAId, union.partnerBId]
  if (!partners.includes(input.survivorId)) {
    throw new ActionError('That relationship does not belong to this person.')
  }

  await unionRepo.update(tx, union.id, { isCurrent: false }, ctx.user.id)

  // A dateless event is still an assertion. Capture-first says a MARRIAGE with
  // no date and no place is no event at all, because nothing was claimed; here
  // the claim IS "they divorced", and the date simply is not known.
  if (input.reason === 'divorced' && union.type === 'MARRIAGE') {
    const existing = await findLiveUnionEvent(tx, union.id, 'DIVORCE')
    if (!existing) {
      await eventRepo.create(tx, {
        tenantId: ctx.tenantId, subjectType: 'UNION', subjectId: union.id,
        type: 'DIVORCE', isPreferred: true, createdBy: ctx.user.id,
      })
    }
  }

  if (input.reason === 'widowed') {
    const partnerId = partners.find((id) => id !== null && id !== input.survivorId) ?? null
    if (partnerId !== null) {
      // Never a second one: a person already recorded as dead does not need
      // this form's opinion on the matter.
      const [alreadyDead] = await tx.select().from(event).where(and(
        eq(event.subjectType, 'PERSON'), eq(event.subjectId, partnerId),
        eq(event.type, 'DEATH'), isNull(event.deletedAt),
      ))
      if (!alreadyDead) {
        await eventRepo.create(tx, {
          tenantId: ctx.tenantId, subjectType: 'PERSON', subjectId: partnerId,
          type: 'DEATH', isPreferred: true, createdBy: ctx.user.id,
        })
      }
    }
  }
}

export async function endUnionAction(
  slug: string, input: EndUnionInput,
): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    await _endUnion(ctx, tx, input)
    return null
  }))
}

// ---- addSpouse ----

export type AddSpouseInput = {
  personId: string
  spouse: NewOrExisting
  unionType?: FamilyUnion['type']
  marriedOn?: DateInput
  marriedAtText?: string
  /** Adopt an existing single-parent union as THIS relationship rather than
   * creating a new one: the spouse fills its empty partner slot and becomes a
   * parent of its children.
   *
   * The adopted union *becomes* the relationship — no second row is written
   * beside it. Filling the slot and still creating a union for the marriage
   * would leave the couple recorded twice, which is half of the bug this
   * exists to fix. A marriage lives on one row, so at most one union can be
   * adopted per call.
   *
   * Omitted — overwhelmingly the common case — behaviour is exactly what it
   * was before this existed. */
  alsoParentOf?: { unionId: string; relationship: ChildLink['relationshipToParentA'] }
}

// Turn an existing single-parent union into this couple's relationship: the
// spouse fills the empty slot and becomes a parent of every child already on
// it. Every refusal here happens before the first write, so a rejected adoption
// leaves the union exactly as it was.
//
// Why the union must already have a child: an open-slot union with no children
// is an empty record the tree does not even draw, so adopting one would assert
// nothing and be indistinguishable from a plain new union.
async function adoptUnionAsSpouse(
  ctx: MemberCtx,
  tx: TenantTx,
  args: {
    unionId: string
    relationship: ChildLink['relationshipToParentA']
    personId: string
    spouseId: string
    unionType: FamilyUnion['type']
  },
): Promise<FamilyUnion> {
  const union = await unionRepo.get(tx, args.unionId)
  if (!union || union.deletedAt !== null) {
    throw new ActionError('That family record no longer exists.')
  }

  // Which slot holds the person whose page this is — and therefore which slot
  // the spouse fills, and which side of each child link they land on.
  const personIsA = union.partnerAId === args.personId
  const personIsB = union.partnerBId === args.personId
  if (!personIsA && !personIsB) {
    throw new ActionError('That family record does not belong to this person.')
  }

  const openSlotIsB = personIsA && union.partnerBId === null
  const openSlotIsA = personIsB && union.partnerAId === null
  if (!openSlotIsA && !openSlotIsB) {
    // Owner decision, 2026-08-18 (Task 8c, §3.7): worded as the CONSTRAINT
    // ("can hold at most two"), never as an assertion of current state
    // ("already has two recorded") — the raw union row this reads
    // (partnerBId !== null) can be true while cardFor (Task 8) has that
    // partner hidden from every render on this page, so "already has two
    // parents recorded" would flatly contradict what the curator is looking
    // at. No name, no confirmation that the occupied slot holds anyone in
    // particular — just the rule and the next step.
    throw new ActionError(
      'A family record can hold at most two partners. Add this partner as a new relationship instead.',
    )
  }

  const links = await tx.select().from(childLink).where(eq(childLink.unionId, union.id))
  if (links.length === 0) {
    throw new ActionError('That family has no children recorded, so there is no parent to add.')
  }

  // Filling the slot makes the spouse a parent of every child on this union at
  // once, so each of those edges is checked — the same guard, and the same
  // reason, as _addParent's own open-slot fill.
  await assertNoCycleForUnionPartner(tx, union.id, args.spouseId)

  const updated = await unionRepo.update(tx, union.id, {
    ...(openSlotIsB ? { partnerBId: args.spouseId } : { partnerAId: args.spouseId }),
    type: args.unionType,
  }, ctx.user.id)

  // One selection covers every child on the union: they share the same new
  // second parent. A spouse who is biological parent to one and step to another
  // belongs on the details page, not on an add form.
  for (const link of links) {
    await unionRepo.updateChild(tx, link.id, openSlotIsB
      ? { relationshipToParentB: args.relationship }
      : { relationshipToParentA: args.relationship }, ctx.user.id)
  }

  return updated
}

async function _addSpouse(
  ctx: MemberCtx, tx: TenantTx, input: AddSpouseInput,
): Promise<{ unionId: string; spouseId: string }> {
  const unionType = input.unionType ?? 'UNKNOWN'
  const marriedText = input.marriedOn?.text ?? ''
  const marriedPlace = input.marriedAtText?.trim() ?? ''

  // A wedding date belongs to a marriage (assertMarriageAllowedOn). Blank
  // fields claim no marriage at all, so a partnership with nothing typed in
  // them is an ordinary partnership and never reaches the assert.
  //
  // Kept here, on the input, as well as in _setUnionEvent: this runs before
  // lockTenantGraph and before any read, so failing it does not take a lock,
  // create a person, or touch a row. The form no longer offers these fields
  // unless "Married" is selected, so this is the boundary for a tampered post
  // or a non-form caller — the same "app layer refuses with a message that
  // says what you did, DB/UI are backstops" pattern used throughout this file.
  if (marriedText.trim() !== '' || marriedPlace !== '') {
    assertMarriageAllowedOn(unionType)
  }

  // Task 7: serialize check-then-write against a concurrent writer on this
  // tenant's graph — taken before the first guard read, never between a
  // read and its write.
  await lockTenantGraph(tx, ctx.tenantId)
  await requireLivePerson(tx, input.personId)
  if (identityIdOf(input.spouse) === input.personId) {
    throw new ActionError("A person can't be their own spouse.")
  }

  const spouseId = await resolvePerson(ctx, tx, input.spouse)

  // One couple, one union. findUnionBetween has existed since _addChildToPerson
  // needed it, but nothing on this path consulted it, so adding the same person
  // as a partner twice quietly produced two live unions for one couple and left
  // every reader guessing which one carried the marriage.
  //
  // Refused rather than reused-and-updated: a second save would otherwise
  // overwrite a wedding date recorded earlier, and an accidental double-add is
  // indistinguishable from a deliberate edit. Details get changed on the union
  // page, and the message says so.
  const existing = await findUnionBetween(tx, ctx.tenantId, input.personId, spouseId)
  if (existing) {
    // Owner decision, 2026-08-18 (Task 8c, §3.7), same reasoning as the
    // open-slot refusal above: reworded to state the rule rather than assert
    // that a specific, nameable relationship is on screen. Both ids that can
    // reach this branch already passed requireLivePerson, so today this
    // never actually matches a taken-down occupant — but the wording is kept
    // in step with the other guard so neither one depends on that staying
    // true as the code around it changes.
    throw new ActionError(
      'A couple can only be recorded as partners once. Open the existing relationship to change its details.',
    )
  }

  const union = input.alsoParentOf
    ? await adoptUnionAsSpouse(ctx, tx, {
        unionId: input.alsoParentOf.unionId,
        relationship: input.alsoParentOf.relationship,
        personId: input.personId,
        spouseId,
        unionType,
      })
    : await unionRepo.create(tx, {
        tenantId: ctx.tenantId, partnerAId: input.personId, partnerBId: spouseId,
        type: unionType, createdBy: ctx.user.id,
      })

  // On the UNION, never on a partner: a marriage is a property of the pair.
  // Capture-first — no date and no place means no event, not an UNKNOWN one.
  // The guard at the top of this function has already established that
  // reaching here with either value set means unionType === 'MARRIAGE'.
  if (marriedText.trim() !== '' || marriedPlace !== '') {
    const place = marriedPlace === '' ? undefined : await placeRepo.findOrCreate(tx, {
      tenantId: ctx.tenantId, rawText: marriedPlace, createdBy: ctx.user.id,
    })
    await eventRepo.create(tx, {
      tenantId: ctx.tenantId, subjectType: 'UNION', subjectId: union.id, type: 'MARRIAGE',
      ...dateFieldsFor(marriedText), placeId: place?.id,
      isPreferred: true, createdBy: ctx.user.id,
    })
  }

  return { unionId: union.id, spouseId }
}

export async function addSpouseAction(
  slug: string, input: AddSpouseInput,
): Promise<ActionResult<{ unionId: string; spouseId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _addSpouse(ctx, tx, input)))
}

// ---- setUnionEvent ----

export type SetUnionEventInput = {
  unionId: string
  type: 'MARRIAGE' | 'DIVORCE'
  date?: DateInput
  placeText: string
}

/** The union's live, preferred event of one type — the row the union page
 * edits. Unions can already carry several MARRIAGE assertions (loadUnionEvents
 * runs them through pickPreferred), and the non-preferred ones are competing
 * claims, not mess: this touches only the one the profile actually displays.
 *
 * Exported because two guards outside _setUnionEvent ask the same question
 * before letting a write through: _updateUnion's type-change guard ("is there
 * a marriage recorded here?", before allowing a departure from MARRIAGE), and
 * undo.ts's door 1, which asks it of the type an undo would restore.
 * _updateUnionDetails calls it too, for DIVORCE, to decide whether the Status
 * checkbox is allowed to take effect. */
export async function findLiveUnionEvent(
  tx: TenantTx, unionId: string, type: 'MARRIAGE' | 'DIVORCE',
): Promise<Event | null> {
  const rows = await tx.select().from(event).where(and(
    eq(event.subjectType, 'UNION'),
    eq(event.subjectId, unionId),
    eq(event.type, type),
    isNull(event.deletedAt),
  )).orderBy(event.createdAt)
  return pickPreferred(rows)
}

async function _setUnionEvent(
  ctx: MemberCtx, tx: TenantTx, input: SetUnionEventInput,
): Promise<{ eventId: string | null }> {
  // Serialize against a concurrent writer on this tenant's graph, taken BEFORE
  // the guard read rather than between the read and the write.
  //
  // Without it the marriage rule is only best-effort. Two transactions can each
  // pass every guard and still leave the contradiction: A reads the union as
  // MARRIAGE and inserts the wedding; B reads it as MARRIAGE too, finds no live
  // marriage event (A is uncommitted), and writes type = PARTNERSHIP. Both
  // commit, and a live MARRIAGE event now sits on a PARTNERSHIP union. They
  // touch different rows, so no row-level conflict stops them — only this lock
  // does. Same reasoning and same placement as _addSpouse's (Task 7).
  //
  // pg_advisory_xact_lock is re-entrant within a transaction, so
  // _updateUnionDetails taking it here and again in _updateUnion is free.
  await lockTenantGraph(tx, ctx.tenantId)

  // FK checks bypass RLS: event.subjectId is polymorphic, not FK-backed at
  // all, so nothing but this read stops a caller from attaching an event to
  // another tenant's union (T5 brief). unionRepo.get is scoped by `tx`'s RLS
  // to ctx.tenantId, so a foreign unionId simply returns undefined here.
  const union = await unionRepo.get(tx, input.unionId)
  if (!union) throw new ActionError('That family is not in this tree.')

  // FINAL REVIEW, Critical. Above the blank-both branch below, which is the
  // data-loss path: a form seeded from getUnionEditBundle's nulled marriage /
  // divorce posts blank fields, and that branch reads blank as "retract this"
  // and soft-deletes events the member was never shown. See union-takedown.ts
  // for the whole chain. Placed here rather than in _updateUnionDetails so it
  // covers every caller of this function, including setUnionEventAction.
  await assertNoPartnerTakenDown(tx, union)

  const existing = await findLiveUnionEvent(tx, union.id, input.type)
  const dateText = input.date?.text ?? ''
  const placeText = input.placeText.trim()

  // Capture-first at creation, retraction afterwards. Blank-both means "no
  // such fact": with nothing recorded that is simply no event (never one full
  // of UNKNOWNs), and with something recorded it is a retraction — soft, since
  // app_rw has no DELETE grant and a revision must survive to undo.
  //
  // This sits ABOVE the marriage-rule assert, not below it. An assertion needs
  // authorising by the union's type — naming type: 'MARRIAGE' IS the claim
  // "this union is a marriage," so it must be checked against what is stored.
  // A retraction needs no such authorising: removing an event can never be
  // the thing that breaks "a live MARRIAGE event implies a MARRIAGE union,"
  // it can only help satisfy it. Checking the assert above this early return
  // conflated the two, and refused the one submit that repairs the
  // contradiction — clearing a wedding on a union whose type doesn't (yet, or
  // anymore) match.
  if (dateText.trim() === '' && placeText === '') {
    if (existing) await eventRepo.softDelete(tx, existing.id, ctx.user.id)
    return { eventId: null }
  }

  // The same rule _addSpouse applies, enforced against the union's OWN type
  // rather than a caller-supplied one. Naming type: 'MARRIAGE' here IS the
  // claim, so a MARRIAGE event with a date or place on a PARTNERSHIP is
  // refused — and refused before any write, so a refusal scaffolds no place
  // row on its way out.
  if (input.type === 'MARRIAGE') assertMarriageAllowedOn(union.type)

  const place = placeText === '' ? undefined : await placeRepo.findOrCreate(tx, {
    tenantId: ctx.tenantId, rawText: placeText, createdBy: ctx.user.id,
  })

  // Correction revises the assertion that exists; it never stacks a second
  // one. eventRepo.create with isPreferred would clear the sibling's flag and
  // LOOK right on the page, while leaving a demoted ghost row behind and a
  // history that reads like two weddings.
  //
  // placeId is `?? null`, not `?? undefined`: a cleared place must null the
  // column. `undefined` would be dropped from the patch and silently keep the
  // old place attached to a date the user just changed.
  if (existing) {
    await eventRepo.update(tx, existing.id, {
      ...dateFieldsFor(dateText), placeId: place?.id ?? null,
    }, ctx.user.id, crypto.randomUUID())
    return { eventId: existing.id }
  }

  const row = await eventRepo.create(tx, {
    tenantId: ctx.tenantId, subjectType: 'UNION', subjectId: union.id, type: input.type,
    ...dateFieldsFor(dateText), placeId: place?.id,
    isPreferred: true, createdBy: ctx.user.id,
  })
  return { eventId: row.id }
}

export async function setUnionEventAction(
  slug: string, input: SetUnionEventInput,
): Promise<ActionResult<{ eventId: string | null }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _setUnionEvent(ctx, tx, input)))
}

// ---- updateUnion ----

/** Refusing rather than dropping, for the same reason assertMarriageAllowedOn
 * refuses: silently retracting a recorded wedding is data loss the user never
 * asked for. Named so the message lives in exactly one place — the union form
 * shows it verbatim and the test asserts on it. */
export const LEAVE_MARRIAGE_MESSAGE =
  'Clear the marriage date and place before changing this to something other than a marriage.'

export type UpdateUnionInput = {
  unionId: string
  type?: FamilyUnion['type']
  isCurrent?: boolean
}

/** The union's own columns. The type rule keys off LEAVING 'MARRIAGE', not off
 * where it lands: assertMarriageAllowedOn refuses a MARRIAGE event on any
 * non-MARRIAGE union, so 'UNKNOWN' contradicts a recorded wedding exactly as
 * 'PARTNERSHIP' does, and the union page's picker offers both. A
 * destination-keyed rule would leave the enum a hole to walk through. */
async function _updateUnion(
  ctx: MemberCtx, tx: TenantTx, input: UpdateUnionInput,
): Promise<void> {
  // Before the guard read, for the reason spelled out in _setUnionEvent: this
  // function is the other half of that race. B's type change and A's marriage
  // write each pass their own guard on state the other has not committed yet.
  await lockTenantGraph(tx, ctx.tenantId)

  const union = await unionRepo.get(tx, input.unionId)
  if (!union) throw new ActionError('That family is not in this tree.')
  if (union.deletedAt !== null) throw new ActionError('That family has been removed.')

  // FINAL REVIEW, Critical — the second half of the union write surface. A
  // union page save that sends no marriage or divorce patch at all still
  // reaches here (the type dropdown and the "current" checkbox), and those
  // are facts about the couple too. Guarding both this and _setUnionEvent
  // costs no extra read — each already has the union row in hand — and means
  // _updateUnionDetails is covered whichever of its branches runs.
  await assertNoPartnerTakenDown(tx, union)

  const leavingMarriage = input.type !== undefined
    && union.type === 'MARRIAGE' && input.type !== 'MARRIAGE'
  if (leavingMarriage && await findLiveUnionEvent(tx, union.id, 'MARRIAGE')) {
    throw new ActionError(LEAVE_MARRIAGE_MESSAGE)
  }

  // Only what actually moved: unionRepo.update records a revision per changed
  // column, and writing a column to the value it already holds would put a
  // no-op entry in Activity for every save.
  const patch: { type?: FamilyUnion['type']; isCurrent?: boolean } = {}
  if (input.type !== undefined && input.type !== union.type) patch.type = input.type
  if (input.isCurrent !== undefined && input.isCurrent !== union.isCurrent) {
    patch.isCurrent = input.isCurrent
  }
  if (Object.keys(patch).length === 0) return

  await unionRepo.update(tx, union.id, patch, ctx.user.id)
}

export async function updateUnionAction(
  slug: string, input: UpdateUnionInput,
): Promise<ActionResult<void>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _updateUnion(ctx, tx, input)))
}

// ---- updateUnionDetails ----

/** Both fields required — see the Interfaces note above. A caller that means
 * "leave the marriage alone" omits the whole patch; a caller that means "clear
 * it" sends both fields blank. Optional fields made those two cases
 * indistinguishable, which cost a recorded place. */
export type UnionEventPatch = { date: DateInput; placeText: string }

export type UpdateUnionDetailsInput = {
  unionId: string
  type: FamilyUnion['type']
  isCurrent: boolean
  /** Absent means "the form did not offer these fields" (the sections are
   * hidden for a non-marriage union) — leave what is stored alone. Present
   * means a full patch of that event's own fields, blank included, so
   * "clear this" and "change this" travel the same path. */
  marriage?: UnionEventPatch
  divorce?: UnionEventPatch
}

/** Everything the union page's single Save writes, in one transaction.
 *
 * Order is load-bearing, but not uniformly type-first. A retraction is
 * applied before the guard that judges what is recorded; an assertion is
 * applied after the type that authorises it.
 *
 * Sequential throughout, never Promise.all: these share one tx, and one pg
 * connection cannot interleave them. */
async function _updateUnionDetails(
  ctx: MemberCtx, tx: TenantTx, input: UpdateUnionDetailsInput,
): Promise<void> {
  // A retraction goes before the guard that judges what is recorded; an
  // assertion goes after the type that authorises it.
  //
  // _updateUnion refuses a move away from MARRIAGE while a wedding is still on
  // record. Applied blindly type-first, that refuses the very sequence the
  // refusal message asks for — clear the date and place, then change the type —
  // because the event is still live when the guard reads it. Clearing first
  // means the guard judges the end state this submit is actually asking for.
  //
  // Keeping type-first for a non-blank marriage is equally deliberate:
  // _setUnionEvent asserts against the union's STORED type, so marking a
  // scaffolded UNKNOWN union married and dating the wedding in one submit only
  // works if the type lands first. Both orderings are pinned by tests.
  //
  // Leaving MARRIAGE while KEEPING a date is still refused: the clear branch
  // does not run, the type write goes first, and the guard sees the live event.
  const clearingMarriage = input.marriage !== undefined
    && input.marriage.date.text.trim() === ''
    && input.marriage.placeText.trim() === ''

  if (input.marriage && clearingMarriage) {
    await _setUnionEvent(ctx, tx, {
      unionId: input.unionId, type: 'MARRIAGE',
      date: input.marriage.date, placeText: input.marriage.placeText,
    })
  }

  // This runs the tenant-scoped read and the refusals (foreign union, removed
  // union, leaving MARRIAGE). It is NOT always the first write of the
  // transaction: on the clearing branch above, _setUnionEvent's soft-delete
  // has deliberately already landed so the guard judges the end state this
  // submit is asking for. What protects a refused submit is atomicity, not
  // ordering — everything here shares one transaction, so a throw rolls that
  // soft-delete back along with the rest, and the whole form's worth of
  // changes is left unapplied rather than half of it.
  await _updateUnion(ctx, tx, { unionId: input.unionId, type: input.type })

  if (input.marriage && !clearingMarriage) {
    await _setUnionEvent(ctx, tx, {
      unionId: input.unionId, type: 'MARRIAGE',
      date: input.marriage.date, placeText: input.marriage.placeText,
    })
  }

  if (input.divorce) {
    await _setUnionEvent(ctx, tx, {
      unionId: input.unionId, type: 'DIVORCE',
      date: input.divorce.date, placeText: input.divorce.placeText,
    })
  }

  // Keyed off what is STORED, not what this submit happened to send. A union can
  // carry a live DIVORCE event while the form never rendered the divorce section
  // (a partnership that ended, or a marriage whose wedding was cleared first), and
  // in that case the Status checkbox alone must not be able to claim the
  // relationship is current.
  const liveDivorce = await findLiveUnionEvent(tx, input.unionId, 'DIVORCE')

  // Recording a divorce ends the union, stated in the UI before you submit.
  // deriveMaritalStatus already excludes a divorced union from "current", so
  // leaving is_current true would not change the derived status — but it
  // would leave the stored row saying two things at once.
  //
  // Clearing a divorce does NOT restore it: the relationship did end, and
  // re-marking it current is a claim only a human can make, in the Status
  // control. So this reads input.isCurrent whenever no divorce is on record
  // (including immediately after a submit that cleared one), and forces
  // false whenever one is still live — whether or not THIS submit is the one
  // that set it.
  await _updateUnion(ctx, tx, {
    unionId: input.unionId,
    isCurrent: liveDivorce !== null ? false : input.isCurrent,
  })
}

export async function updateUnionDetailsAction(
  slug: string, input: UpdateUnionDetailsInput,
): Promise<ActionResult<void>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _updateUnionDetails(ctx, tx, input)))
}

// ---- addChild ----

export type AddChildInput = {
  unionId: string
  child: NewOrExisting
  relationshipToParentA?: ChildLink['relationshipToParentA']
  relationshipToParentB?: ChildLink['relationshipToParentB']
}

async function _addChild(
  ctx: MemberCtx, tx: TenantTx, input: AddChildInput,
): Promise<{ childId: string }> {
  // Task 7: same lock as every other graph mutation here. Re-entrant when
  // _addChildToPerson/_addSibling already took it (Postgres advisory locks
  // are re-entrant within one transaction) — free when called directly.
  await lockTenantGraph(tx, ctx.tenantId)
  const union = await unionRepo.get(tx, input.unionId)
  if (!union) throw new ActionError('Union not found')

  const childExistingId = identityIdOf(input.child)
  if (childExistingId !== null
    && (childExistingId === union.partnerAId || childExistingId === union.partnerBId)) {
    throw new ActionError('This person is a parent in this family.')
  }

  // audit-ui-guards #4: a relationship claimed for a slot that isn't
  // filled would silently attach a label (e.g. ADOPTED) to a parent who
  // doesn't exist on this union. Checked before resolvePerson — purely
  // structural, no need to touch (or create) the child first.
  if (input.relationshipToParentA !== undefined && union.partnerAId === null) {
    throw new ActionError('This family has no first parent recorded yet.')
  }
  if (input.relationshipToParentB !== undefined && union.partnerBId === null) {
    throw new ActionError('This family has no second parent recorded yet.')
  }

  const childId = await resolvePerson(ctx, tx, input.child)

  // audit-dag F1 (Critical): the add-relative picker can only ever filter
  // on the page's own person, never the union's other partner — so a
  // union's second partner's ancestry is never consulted by the UI. This
  // is also the boundary for the tampering variant where `unionId` arrives
  // as plain FormData validated only as "in this tenant": whichever union
  // it names, we check its REAL partners here, not who the caller claims
  // they are. Check the actual edge being created, for every partner slot
  // that is filled — not just the page's person.
  for (const parentId of [union.partnerAId, union.partnerBId]) {
    if (parentId) {
      await assertNoCycleForEdge(
        tx, parentId, childId,
        'That change would make someone their own ancestor.',
      )
    }
  }

  // Both slots derive their default the same way: a filled partner slot
  // defaults that side to BIOLOGICAL, an open (null) slot defaults to
  // UNKNOWN. A two-parent union therefore defaults BIOLOGICAL/BIOLOGICAL; a
  // single-parent union defaults the missing side to UNKNOWN — symmetric
  // regardless of which slot (A or B) happens to be the open one.
  await unionRepo.addChild(tx, {
    tenantId: ctx.tenantId, unionId: input.unionId, personId: childId,
    relationshipToParentA: input.relationshipToParentA
      ?? (union.partnerAId ? 'BIOLOGICAL' : 'UNKNOWN'),
    relationshipToParentB: input.relationshipToParentB
      ?? (union.partnerBId ? 'BIOLOGICAL' : 'UNKNOWN'),
    createdBy: ctx.user.id,
  })
  return { childId }
}

export async function addChildAction(
  slug: string, input: AddChildInput,
): Promise<ActionResult<{ childId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _addChild(ctx, tx, input)))
}

// ---- addChildToPerson ----

export type AddChildToPersonInput = {
  personId: string
  child: NewOrExisting
  otherParent?: NewOrExisting
}

async function _addChildToPerson(
  ctx: MemberCtx, tx: TenantTx, input: AddChildToPersonInput,
): Promise<{ childId: string; unionId: string }> {
  // Task 7: see _addSpouse.
  await lockTenantGraph(tx, ctx.tenantId)
  await requireLivePerson(tx, input.personId)

  const childExistingId = identityIdOf(input.child)
  if (childExistingId === input.personId) {
    throw new ActionError("A person can't be their own parent.")
  }

  let union: FamilyUnion | undefined
  if (input.otherParent) {
    // audit-dag F6, second instance. _addParent guards the same shape
    // (family.ts's open-slot branch) and T5 added the DB-level
    // family_union_distinct_partners CHECK, which does catch this — but only
    // as a raw 23514 that wrapAction turns into "Something went wrong —
    // nothing was saved." Reject at the app layer so the CHECK stays a
    // backstop rather than the primary control, and so the user gets a
    // message that says what they actually did. Checked before resolvePerson,
    // like every other self-identity guard here: a brand-new co-parent is
    // always a fresh row and can never collide, so identityIdOf returning
    // null makes this a no-op on that path — and nothing is created or
    // touched when it does fire.
    if (identityIdOf(input.otherParent) === input.personId) {
      throw new ActionError("A person can't be their own co-parent.")
    }
    const otherParentId = await resolvePerson(ctx, tx, input.otherParent)
    if (childExistingId !== null && childExistingId === otherParentId) {
      throw new ActionError("A person can't be their own parent.")
    }
    union = await findUnionBetween(tx, ctx.tenantId, input.personId, otherParentId)
    if (!union) {
      union = await unionRepo.create(tx, {
        tenantId: ctx.tenantId, partnerAId: input.personId, partnerBId: otherParentId,
        type: 'UNKNOWN', createdBy: ctx.user.id,
      })
    }
  } else {
    union = await findSingleParentUnion(tx, ctx.tenantId, input.personId)
    if (!union) {
      // audit-ui-guards #5: this branch is only ever reached, in the real
      // app, when the add-relative page found zero unions for personId (no
      // otherParent and no unionId field rendered at all). If personId
      // actually has a recorded union already, arriving here means the
      // caller's chosen union got lost — most plausibly a stripped/
      // tampered `unionId` form field — and scaffolding yet another,
      // unrelated single-parent union would silently attach the new child
      // to the wrong family. Fail loudly instead of guessing.
      const existing = await findPartnerUnions(tx, ctx.tenantId, input.personId)
      if (existing.length > 0) {
        throw new ActionError('This person already has a family recorded — choose which one before adding a child.')
      }
      union = await unionRepo.create(tx, {
        tenantId: ctx.tenantId, partnerAId: input.personId, partnerBId: null,
        type: 'UNKNOWN', createdBy: ctx.user.id,
      })
    }
  }

  const { childId } = await _addChild(ctx, tx, { unionId: union.id, child: input.child })
  return { childId, unionId: union.id }
}

export async function addChildToPersonAction(
  slug: string, input: AddChildToPersonInput,
): Promise<ActionResult<{ childId: string; unionId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _addChildToPerson(ctx, tx, input)))
}

// ---- addParent ----

export type AddParentInput = { childId: string; parent: NewOrExisting }

async function _addParent(
  ctx: MemberCtx, tx: TenantTx, input: AddParentInput,
): Promise<{ parentId: string; unionId: string }> {
  // Task 7: see _addSpouse.
  await lockTenantGraph(tx, ctx.tenantId)
  await requireLivePerson(tx, input.childId)
  const candidateId = identityIdOf(input.parent)
  if (candidateId === input.childId) {
    throw new ActionError("A person can't be their own parent.")
  }

  // DAG guard (defense in depth, Task 4's standing rule: a client-supplied
  // id must be re-verified server-side regardless of what the UI already
  // filtered). Picking an existing descendant of childId as their parent
  // closes a cycle: childId is already reachable from candidateId via
  // existing child_link/family_union rows, and this would add
  // candidateId --(new union)--> childId on top of that. Only existing
  // people can trigger this — a brand-new person can never already be a
  // descendant of anything, so this is skipped entirely for the common
  // "new person" path. Uses the Task 1 guard (uncapped, soft-delete-
  // inclusive) rather than traversal.ts's display query — a depth cap or a
  // soft-deleted intermediate must never let a real cycle through.
  if (candidateId !== null) {
    await assertNoCycleForEdge(
      tx, candidateId, input.childId,
      "That person is already a descendant — they can't also be a parent.",
    )
  }

  const parentId = await resolvePerson(ctx, tx, input.parent)

  const unions = await findParentUnions(tx, input.childId)
  const openSlot = unions.find((u) => u.partnerAId === null || u.partnerBId === null)

  if (openSlot) {
    // audit-dag F6: _addSpouse already refuses a candidate who resolves to
    // the person already occupying the other slot (family.ts:354-356);
    // _addParent didn't, so filling the open slot with the same person
    // already sitting in the filled one produced a union where both
    // partner slots hold the same person — they'd render as their own
    // spouse, and GEDCOM export would emit HUSB and WIFE pointing at the
    // same individual. Checked against parentId (not candidateId): a
    // brand-new person can never already occupy a slot, but this also
    // covers it correctly since parentId === candidateId whenever
    // candidateId is non-null (the existingId path is a pure lookup, never
    // a create — see resolvePerson).
    const filledPartnerId = openSlot.partnerAId ?? openSlot.partnerBId
    if (filledPartnerId !== null && filledPartnerId === parentId) {
      throw new ActionError('That person is already a parent in this family.')
    }
    if (candidateId !== null) {
      // Filling this slot makes parentId a parent of every child already
      // linked to openSlot, not just input.childId — a union can have
      // multiple children (siblings), and the check above only covered
      // input.childId's own edge (audit-dag F1's multi-child case).
      await assertNoCycleForUnionPartner(tx, openSlot.id, parentId)
    }
    // Revision on family_union.partner_a_id / partner_b_id captured by
    // unionRepo.update, following personRepo.update's pattern.
    const patch = openSlot.partnerBId === null
      ? { partnerBId: parentId }
      : { partnerAId: parentId }
    const updated = await unionRepo.update(tx, openSlot.id, patch, ctx.user.id)
    return { parentId, unionId: updated.id }
  }

  // No parent union at all, OR every existing parent union is already full:
  // either way, a fresh single-parent union linking this child. When the
  // child has no parent union yet, this is a normal biological link
  // (relA BIOLOGICAL / relB UNKNOWN). When every existing union is full,
  // this is an additional step/adoptive scaffold — brief calls for
  // relationshipToParentA UNKNOWN there so we don't silently assert a
  // biological relationship the caller never claimed.
  const isAdditionalUnion = unions.length > 0
  const union = await unionRepo.create(tx, {
    tenantId: ctx.tenantId, partnerAId: parentId, partnerBId: null,
    type: 'UNKNOWN', createdBy: ctx.user.id,
  })
  await unionRepo.addChild(tx, {
    tenantId: ctx.tenantId, unionId: union.id, personId: input.childId,
    relationshipToParentA: isAdditionalUnion ? 'UNKNOWN' : 'BIOLOGICAL',
    relationshipToParentB: 'UNKNOWN',
    createdBy: ctx.user.id,
  })
  return { parentId, unionId: union.id }
}

export async function addParentAction(
  slug: string, input: AddParentInput,
): Promise<ActionResult<{ parentId: string; unionId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _addParent(ctx, tx, input)))
}

// ---- addSibling ----

export type AddSiblingInput = { personId: string; sibling: NewOrExisting }

async function _addSibling(
  ctx: MemberCtx, tx: TenantTx, input: AddSiblingInput,
): Promise<{ siblingId: string; unionId: string }> {
  // Task 7: see _addSpouse.
  await lockTenantGraph(tx, ctx.tenantId)
  await requireLivePerson(tx, input.personId)

  const [union] = await findParentUnions(tx, input.personId)
  if (!union) throw new ActionError('Add a parent first, then add siblings.')

  // Same DAG guard as _addParent, mirrored for the sibling direction:
  // _addSibling works by linking the chosen person as a CHILD of
  // personId's own parent union (via _addChild below) — identical
  // mechanism to a normal child-add, just targeting personId's parents'
  // union instead of personId's own. Picking an existing ancestor of
  // personId as their "sibling" would make that ancestor a child of their
  // own descendant line, closing the same kind of cycle ordinary child-add
  // guards against. Existing-person candidates only, same reasoning as
  // above. Checked per filled parent slot rather than one recursive
  // ancestorsOf(personId) call — candidateId is an ancestor of personId
  // iff it equals, or is itself an ancestor of, one of personId's own
  // parents, which is exactly what assertNoCycleForEdge(parentId,
  // candidateId) tests (is parentId a descendant of candidateId?) for each
  // filled slot. Uses the Task 1 guard (uncapped, soft-delete-inclusive).
  const candidateId = identityIdOf(input.sibling)
  if (candidateId !== null) {
    for (const parentId of [union.partnerAId, union.partnerBId]) {
      if (parentId) {
        await assertNoCycleForEdge(
          tx, parentId, candidateId,
          "That person is already an ancestor — they can't also be a sibling.",
        )
      }
    }
  }

  const { childId } = await _addChild(ctx, tx, { unionId: union.id, child: input.sibling })
  return { siblingId: childId, unionId: union.id }
}

export async function addSiblingAction(
  slug: string, input: AddSiblingInput,
): Promise<ActionResult<{ siblingId: string; unionId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _addSibling(ctx, tx, input)))
}

// Test-only re-exports: the pure internals, driven directly with a
// hand-built ctx inside withTenant() — same pattern as tests/actions-person.test.ts.
export {
  _addSpouse, _addChild, _addChildToPerson, _addParent, _addSibling, _endUnion, _setUnionEvent, _updateUnion,
  _updateUnionDetails,
}
