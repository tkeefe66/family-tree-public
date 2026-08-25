import { and, eq } from 'drizzle-orm'
import { lockTenantGraph, type TenantTx } from '@/lib/db/tenant'
import { membership } from '@/lib/db/schema'
import {
  personRepo, nameRepo, eventRepo, placeRepo, unionRepo,
  type Person, type PersonName, type Event, type EventPatch,
} from '@/lib/db/repos'
import { dateFieldsFor } from '@/lib/domain/date-display'
import { type MaritalStatus } from '@/lib/domain/marital-status'
import { assertMarriageAllowedOn } from './marriage-rule'
import { assertNoPartnerTakenDown } from './union-takedown'
import {
  runInTenant, wrapAction, ActionError, type ActionResult, type MemberCtx,
  _runInTenantForToken,
} from './context'

// `membership` is an infra table (no RLS, no tenant_id column of its own —
// see src/lib/db/schema.ts and src/lib/auth/current.ts). We update it here
// through the SAME tenant-scoped `tx` used for the person insert (not the
// raw `db` handle from client.ts): `tx` is just a transaction on the app_rw
// connection, and app_rw has a blanket UPDATE grant on every table
// (scripts/bootstrap-db.ts) — membership has no RLS policy to interact with,
// so a plain, explicitly tenant+user-filtered UPDATE works inside the same
// transaction as person creation. That buys atomicity for free: if the
// person insert or the membership update fails, both roll back together
// rather than leaving a person created but not linked. (Brief flagged this
// as unverified and offered a db-after-commit fallback if the in-tx update
// misbehaved; it didn't — see the isSelf tests in tests/actions-person.test.ts.)

// audit-ui-guards #1/#2 (Task 6): personRepo.get has no deletedAt filter —
// undo's getTargetRecord depends on that to restore a soft-deleted row, so
// the filter can't live in the repo. Every OTHER call site that resolves a
// client-supplied id into a live, WRITABLE person applies it through here
// instead. Lives in this module (rather than family.ts, where it started)
// because person.ts cannot import from family.ts — family.ts already imports
// _createPerson from here, so the dependency only runs one way.
//
// Reachability is not limited to tampering: the person details page renders
// a removed person on purpose (to show the "Undo removal" banner), so its
// add-name and add-fact forms are one plain navigation away from a removed
// subject. The server check below is the boundary; the forms are additionally
// hidden when the person is removed, so the user never hits a dead end.
export async function requireLivePerson(tx: TenantTx, id: string): Promise<Person> {
  const p = await personRepo.get(tx, id)
  if (!p) throw new ActionError('Person not found')
  if (p.deletedAt) throw new ActionError('That person has been removed from the tree.')
  return p
}

/** Raw user text for a date field; empty/whitespace means "no date entered". */
export type DateInput = { text: string }

// ---- createPerson ----

export type CreatePersonInput = {
  given: string
  /** Middle name(s), free text. The column has always existed; nothing wrote
   *  to it until the create forms started asking. */
  middle?: string
  /** Their surname at birth, when it changed on marriage. Recorded as the BIRTH
   *  name while `surname` becomes a MARRIED one, which is what makes the
   *  profile read "Diana Keefe (née Sullivan)".
   *
   *  Asked of whoever is being added rather than inferred from their gender:
   *  men take their wife's name, same-sex couples marry, and in Spain, Iceland,
   *  Korea and Québec the surname does not change at all. In a genealogy app
   *  those are branches, not edge cases. */
  birthSurname?: string
  /** What they actually go by. Recorded as a separate NICKNAME name marked
   *  preferred, so the tree shows "Tom Keefe" while the birth record keeps
   *  "Thomas Michael Keefe" — a genealogy record wants the name on the
   *  certificate as well as the one people used. */
  preferred?: string
  surname?: string
  sex: Person['sexAtBirth']
  birth?: DateInput
  birthPlaceText?: string
  isSelf?: boolean
}

async function _createPerson(
  ctx: MemberCtx, tx: TenantTx, input: CreatePersonInput,
): Promise<{ personId: string }> {
  const given = input.given.trim()
  if (given === '') throw new ActionError('Given name is required')

  const p = await personRepo.create(tx, {
    tenantId: ctx.tenantId, sexAtBirth: input.sex, createdBy: ctx.user.id,
  })

  const surname = input.surname?.trim() || null
  const birthSurname = input.birthSurname?.trim() || ''
  const preferred = input.preferred?.trim() || ''
  // Each of these is a second name only when it differs from what it would
  // otherwise repeat.
  const hasPreferred = preferred !== '' && preferred !== given
  const changedOnMarriage = birthSurname !== '' && birthSurname !== (surname ?? '')

  // Exactly one row is preferred, and which one is what displayNameFor reads:
  // a nickname beats a married name beats a birth name.
  await nameRepo.add(tx, {
    tenantId: ctx.tenantId, personId: p.id, type: 'BIRTH',
    given, middle: input.middle?.trim() || null,
    surname: changedOnMarriage ? birthSurname : surname,
    isPreferred: !hasPreferred && !changedOnMarriage, createdBy: ctx.user.id,
  })

  if (changedOnMarriage) {
    await nameRepo.add(tx, {
      tenantId: ctx.tenantId, personId: p.id, type: 'MARRIED',
      given, surname, isPreferred: !hasPreferred, createdBy: ctx.user.id,
    })
  }

  if (hasPreferred) {
    // Carries the surname too: a NICKNAME row holding only "Tom" would render
    // as a person called Tom with no family name. The married one, when there
    // is one, since that is the name they go by now.
    await nameRepo.add(tx, {
      tenantId: ctx.tenantId, personId: p.id, type: 'NICKNAME',
      given: preferred, surname, isPreferred: true, createdBy: ctx.user.id,
    })
  }

  // Capture-first: a person with neither a birth date nor a birthplace has no
  // birth event at all — not an event full of UNKNOWNs. But EITHER one alone is
  // worth recording, so the condition is an OR, not a date-only check.
  const birthText = input.birth?.text ?? ''
  const placeText = input.birthPlaceText?.trim() ?? ''
  if (birthText.trim() !== '' || placeText !== '') {
    const place = placeText === '' ? undefined : await placeRepo.findOrCreate(tx, {
      tenantId: ctx.tenantId, rawText: placeText, createdBy: ctx.user.id,
    })
    await eventRepo.create(tx, {
      tenantId: ctx.tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      ...dateFieldsFor(birthText), placeId: place?.id,
      isPreferred: true, createdBy: ctx.user.id,
    })
  }

  if (input.isSelf) {
    // audit-ui-guards #3: an old bookmark to /person/new?self=1 must not
    // silently re-point an already-established self-link — the cold-start
    // link (rendered only when membership.linkedPersonId is null) is the
    // only sanctioned way to set it. Read tenant-scoped through `tx`, not an
    // unscoped handle: FK checks bypass RLS, so this read is the actual
    // security boundary, not just a UX nicety.
    const [existing] = await tx.select({ linkedPersonId: membership.linkedPersonId }).from(membership).where(
      and(eq(membership.tenantId, ctx.tenantId), eq(membership.userId, ctx.user.id)),
    )
    if (existing?.linkedPersonId) {
      throw new ActionError('You are already linked to a person in this tree.')
    }
    await tx.update(membership).set({ linkedPersonId: p.id }).where(
      and(eq(membership.tenantId, ctx.tenantId), eq(membership.userId, ctx.user.id)),
    )
  }

  return { personId: p.id }
}

/** Everybody added to the tree has to be connected to it (owner's rule,
 *  2026-08-13), so standalone creation — a person attached to nothing —
 *  is refused once the tenant holds anyone.
 *
 *  THIS GUARD MUST NOT MOVE INTO _createPerson. That function has two kinds
 *  of caller: the standalone /person/new page (via createPersonAction and
 *  _createPersonForToken, both of which go through here), and resolvePerson
 *  in ./family.ts, which every add-spouse / add-child / add-parent /
 *  add-sibling flow uses to create a person and attach them in the SAME
 *  transaction. Those are the correct way to add someone; guarding
 *  _createPerson itself would refuse all of them the moment a tree stopped
 *  being empty, i.e. immediately.
 *
 *  The empty tenant is the honest exception, not a loophole: there is nothing
 *  to attach a first person to. It is reachable today only after a seed
 *  (src/lib/fixtures/sullivan.ts) — there is no in-app onboarding — but the
 *  rule is stated in terms of the tree's contents rather than special-cased
 *  on how the tenant was made, because that is what it actually means.
 *
 *  The message names the flow that works. It is deliberately not
 *  permission-shaped: nobody here lacks a permission, and telling a curator
 *  they are not allowed to do something they are allowed to do sends them
 *  looking for an admin instead of at the Add-relative buttons.
 *
 *  Exported because /person/new now renders this same string at page load
 *  rather than waiting for a submit to fail (see
 *  src/app/(authed)/person/new/gate.ts). Two copies of one refusal is how the
 *  page and the boundary drift into saying different things; the gate's test
 *  asserts they are the same string. The page check is UX only — this guard
 *  is still the boundary, and a direct POST is still refused here. */
export const CONNECT_TO_TREE_MESSAGE =
  'Everyone in the tree has to be connected to someone. '
  + 'Open the profile of a relative they are related to and use Add parent, '
  + 'Add spouse, Add child or Add sibling — that adds the new person and links '
  + 'them in one step.'

async function _createPersonStandalone(
  ctx: MemberCtx, tx: TenantTx, input: CreatePersonInput,
): Promise<{ personId: string }> {
  // Ahead of any write, so a refusal leaves no half-made person, name or
  // place row behind (the transaction would roll back anyway; not creating
  // them at all is cheaper and easier to reason about).
  if (await personRepo.hasAnyLive(tx)) throw new ActionError(CONNECT_TO_TREE_MESSAGE)
  return _createPerson(ctx, tx, input)
}

export async function createPersonAction(
  slug: string, input: CreatePersonInput,
): Promise<ActionResult<{ personId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _createPersonStandalone(ctx, tx, input)))
}

// Test-only: proves createPersonAction's actual wiring — session lookup,
// membership resolution, and the tenant-scoped transaction — end to end,
// the same way Task 3's _runInTenantForToken proves runInTenant without
// needing cookies()/redirect() request-scope machinery. Every other action
// in this file is exercised via its pure _xxx internal with a hand-built
// ctx (see tests/actions-person.test.ts); this one additionally proves the
// plumbing connects, per the Task 4 brief's reviewer note.
export async function _createPersonForToken(
  token: string, slug: string, input: CreatePersonInput,
): Promise<ActionResult<{ personId: string }>> {
  // Through _createPersonStandalone, like createPersonAction: this is the
  // other standalone entry point, and a test-only door around the
  // connected-to-the-tree rule would prove the wiring of something the real
  // page cannot do. It is also the only way the guard is testable at all —
  // createPersonAction itself reads a session cookie via next/headers.
  return wrapAction(() => _runInTenantForToken(token, slug, (tx, ctx) => _createPersonStandalone(ctx, tx, input)))
}

// ---- updatePerson ----

export type UpdatePersonInput = {
  personId: string
  sex?: Person['sexAtBirth']
  notes?: string
  maritalStatusOverride?: MaritalStatus | null
}

async function _updatePerson(
  ctx: MemberCtx, tx: TenantTx, input: UpdatePersonInput,
): Promise<{ personId: string }> {
  // FINAL REVIEW. _addName, _updateName and _addEvent all gate on this; the
  // three update paths in this file did not, so a MEMBER holding a personId
  // from a stale page or an RSC payload rendered before a takedown could POST
  // here and rewrite sex_at_birth, notes and marital_status_override on the
  // record of someone who asked to be removed — each write landing in the
  // append-only revision table with old and new values in the clear. Task 8b
  // closed update/removeStoryAction on exactly this reasoning: a read path
  // closed without its write path is half a fix.
  //
  // This also refuses edits to an ORDINARILY soft-deleted person, which is
  // requireLivePerson's documented behaviour and what the siblings already do.
  await requireLivePerson(tx, input.personId)

  // undefined (key absent) must leave the stored override alone; null clears
  // it back to derived. An unconditional spread can't tell those apart —
  // same problem _updateEvent solves for placeText/description above.
  await personRepo.update(tx, input.personId, {
    sexAtBirth: input.sex, notes: input.notes,
    ...(input.maritalStatusOverride !== undefined
      ? { maritalStatusOverride: input.maritalStatusOverride } : {}),
  }, ctx.user.id)
  return { personId: input.personId }
}

export async function updatePersonAction(
  slug: string, input: UpdatePersonInput,
): Promise<ActionResult<{ personId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _updatePerson(ctx, tx, input)))
}

// ---- addName / setPreferredName ----

export type AddNameInput = {
  personId: string
  type: PersonName['type']
  given: string
  middle?: string
  surname?: string
  suffix?: string
  makePreferred: boolean
}

async function _addName(ctx: MemberCtx, tx: TenantTx, input: AddNameInput): Promise<{ nameId: string }> {
  // Rule: inserts must verify their target through a tenant-scoped read —
  // FK checks bypass RLS. personName.personId has a plain FK to person.id
  // with no tenant awareness, so a straight insert would happily attach a
  // name to ANY tenant's person if the caller supplied a foreign id; reading
  // the person through `tx` first (RLS-scoped to ctx.tenantId) is what
  // actually enforces the boundary. requireLivePerson also refuses a removed
  // person — see its header.
  await requireLivePerson(tx, input.personId)

  const row = await nameRepo.add(tx, {
    tenantId: ctx.tenantId, personId: input.personId, type: input.type,
    given: input.given, middle: input.middle, surname: input.surname, suffix: input.suffix,
    isPreferred: input.makePreferred, createdBy: ctx.user.id,
  })
  return { nameId: row.id }
}

export async function addNameAction(
  slug: string, input: AddNameInput,
): Promise<ActionResult<{ nameId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _addName(ctx, tx, input)))
}

export type UpdateNameInput = {
  nameId: string
  type?: PersonName['type']
  given?: string
  middle?: string
  surname?: string
  suffix?: string
}

/** Corrects an existing name rather than adding another one.
 *
 *  Until this existed the only way to fix a typo was to add a SECOND name and
 *  promote it, which leaves the wrong spelling on the record permanently. For a
 *  person's own name that is not a workaround — it is a second version of who
 *  they are, visible to everyone in the tree.
 *
 *  Any member may do this, matching the open-editing rule the rest of the graph
 *  follows (decision 2026-08-14). */
export async function _updateName(
  ctx: MemberCtx, tx: TenantTx, input: UpdateNameInput,
): Promise<{ nameId: string }> {
  // The nameId is caller-supplied and person_name.person_id is a plain FK with
  // no tenant awareness, so this tenant-scoped read is the boundary — not a
  // convenience. A foreign id simply returns undefined here. Same rule
  // _addName's header states for inserts.
  const existing = await nameRepo.get(tx, input.nameId)
  if (!existing) throw new ActionError('That name is not in this family tree.')

  // A removed person's record is not editable, matching requireLivePerson on
  // every other write path — otherwise a name could be corrected on someone the
  // tree no longer shows.
  await requireLivePerson(tx, existing.personId)

  await nameRepo.update(tx, input.nameId, {
    type: input.type,
    given: input.given,
    middle: normalizeText(input.middle),
    surname: normalizeText(input.surname),
    suffix: normalizeText(input.suffix),
  }, ctx.user.id)

  return { nameId: input.nameId }
}

export async function updateNameAction(
  slug: string, input: UpdateNameInput,
): Promise<ActionResult<{ nameId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _updateName(ctx, tx, input)))
}

export type SetPreferredNameInput = { nameId: string }

async function _setPreferredName(
  ctx: MemberCtx, tx: TenantTx, input: SetPreferredNameInput,
): Promise<{ nameId: string }> {
  // FINAL REVIEW, see _updatePerson. Promoting a name is a write to the
  // person's record — it decides which name every page prints — so it asks the
  // same question _updateName two functions up already asks, through the same
  // tenant-scoped read: person_name.person_id is a plain FK with no tenant
  // awareness, so a foreign nameId simply returns undefined here.
  const existing = await nameRepo.get(tx, input.nameId)
  if (!existing) throw new ActionError('That name is not in this family tree.')
  await requireLivePerson(tx, existing.personId)

  const row = await nameRepo.setPreferred(tx, input.nameId, ctx.user.id)
  return { nameId: row.id }
}

export async function setPreferredNameAction(
  slug: string, input: SetPreferredNameInput,
): Promise<ActionResult<{ nameId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _setPreferredName(ctx, tx, input)))
}

// Forms post every field on every submit, so an untouched optional text box
// arrives as ''. Against a NULL column that reads as a change and writes a
// revision, splitting one user action into two history rows with two Undo
// buttons (found in the phase-1b live gate). Empty means absent: store null.
function normalizeText(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

// ---- addEvent / updateEvent ----

export type AddEventInput = {
  subjectType: Event['subjectType']
  subjectId: string
  type: Event['type']
  date?: DateInput
  placeText?: string
  /** IMMIGRATION only — where the subject left from, as opposed to
   *  `placeText` (where they arrived). Ignored for every other type. */
  fromPlaceText?: string
  description?: string
  makePreferred: boolean
  isUncertain?: boolean
}

async function _addEvent(ctx: MemberCtx, tx: TenantTx, input: AddEventInput): Promise<{ eventId: string }> {
  // Rule: inserts must verify their target through a tenant-scoped read —
  // FK checks bypass RLS. event.subjectId isn't even FK-backed (it's
  // polymorphic across person/family_union), so nothing stops a straight
  // insert from attaching an event to another tenant's row; reading the
  // subject through `tx` first (RLS-scoped to ctx.tenantId) is what
  // actually enforces the boundary. requireLivePerson also refuses a removed
  // person — see its header.
  if (input.subjectType === 'PERSON') {
    await requireLivePerson(tx, input.subjectId)
  } else {
    const union = await unionRepo.get(tx, input.subjectId)
    if (!union) throw new ActionError('Union not found')
    // FINAL REVIEW: the PERSON branch above refuses a taken-down subject, so
    // the UNION branch asks the same question of both partners rather than
    // leaving this the one add-a-fact path that does not.
    await assertNoPartnerTakenDown(tx, union)
    // The third writer of a union MARRIAGE event (final whole-branch review).
    // Both subjectType and type arrive from the caller here, so this generic
    // add-a-fact path can name a wedding on any union it is handed — including
    // a PARTNERSHIP one, which is exactly the contradiction _addSpouse and
    // _setUnionEvent already refuse. Asked of the union's OWN type, from the
    // tenant-scoped read above, and before any write, so a refusal scaffolds
    // no place row on its way out.
    if (input.type === 'MARRIAGE') assertMarriageAllowedOn(union.type)
  }

  let placeId: string | undefined
  const placeText = input.placeText?.trim()
  if (placeText) {
    const place = await placeRepo.findOrCreate(tx, {
      tenantId: ctx.tenantId, rawText: placeText, createdBy: ctx.user.id,
    })
    placeId = place.id
  }

  // fromPlaceText only means anything for IMMIGRATION — resolved the same
  // way as placeText (find-or-create by exact rawText within the tenant).
  let fromPlaceId: string | undefined
  const fromPlaceText = input.type === 'IMMIGRATION' ? input.fromPlaceText?.trim() : undefined
  if (fromPlaceText) {
    const fromPlace = await placeRepo.findOrCreate(tx, {
      tenantId: ctx.tenantId, rawText: fromPlaceText, createdBy: ctx.user.id,
    })
    fromPlaceId = fromPlace.id
  }

  const row = await eventRepo.create(tx, {
    tenantId: ctx.tenantId, subjectType: input.subjectType, subjectId: input.subjectId, type: input.type,
    ...dateFieldsFor(input.date?.text ?? ''),
    placeId, fromPlaceId, description: normalizeText(input.description), isPreferred: input.makePreferred,
    isUncertain: input.isUncertain ?? false,
    createdBy: ctx.user.id,
  })
  return { eventId: row.id }
}

export async function addEventAction(
  slug: string, input: AddEventInput,
): Promise<ActionResult<{ eventId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _addEvent(ctx, tx, input)))
}

export type UpdateEventInput = {
  eventId: string
  date?: DateInput
  placeText?: string
  /** IMMIGRATION only — see AddEventInput.fromPlaceText. Ignored (like
   *  placeText's counterpart never applies) for every other event type. */
  fromPlaceText?: string
  description?: string
  isUncertain?: boolean
}

async function _updateEvent(ctx: MemberCtx, tx: TenantTx, input: UpdateEventInput): Promise<{ eventId: string }> {
  // FINAL REVIEW, see _updatePerson. _addEvent gates its PERSON branch on
  // requireLivePerson; correcting an existing fact did not, so a member
  // holding an eventId could edit a birth date or a death place on a
  // taken-down person's record. The event has to be read first to know whose
  // record it is — eventRepo.get is tenant-scoped by `tx`'s RLS, so a foreign
  // id returns undefined here, which is the same boundary read _addEvent's
  // header describes.
  //
  // A UNION subject cannot use requireLivePerson — it takes one personId and a
  // union has two — so it asks the same question through the module the
  // Critical fix put the union half of this rule in. Without it this generic
  // edit-a-fact path is a fourth door onto the wedding of a couple with a
  // taken-down partner, past the three family.ts guards.
  const existing = await eventRepo.get(tx, input.eventId)
  if (!existing) throw new ActionError('That fact is not in this family tree.')
  if (existing.subjectType === 'PERSON') {
    await requireLivePerson(tx, existing.subjectId)
  } else {
    const union = await unionRepo.get(tx, existing.subjectId)
    if (!union) throw new ActionError('That fact is not in this family tree.')
    await assertNoPartnerTakenDown(tx, union)
  }

  let placeId: string | null | undefined
  if (input.placeText !== undefined) {
    const trimmed = input.placeText.trim()
    if (trimmed === '') {
      placeId = null
    } else {
      const place = await placeRepo.findOrCreate(tx, {
        tenantId: ctx.tenantId, rawText: trimmed, createdBy: ctx.user.id,
      })
      placeId = place.id
    }
  }

  // Same resolution as placeId above, gated on the event's own type (loaded
  // above via `existing`, not the caller — an update never carries `type`).
  let fromPlaceId: string | null | undefined
  if (existing.type === 'IMMIGRATION' && input.fromPlaceText !== undefined) {
    const trimmed = input.fromPlaceText.trim()
    if (trimmed === '') {
      fromPlaceId = null
    } else {
      const fromPlace = await placeRepo.findOrCreate(tx, {
        tenantId: ctx.tenantId, rawText: trimmed, createdBy: ctx.user.id,
      })
      fromPlaceId = fromPlace.id
    }
  }

  // A date re-parse always replaces all five date fields together (brief):
  // never mix an old dateText with newly-parsed structured fields or vice
  // versa. Grouped date undo (audit-dataloss #4): those five columns must
  // also move together on UNDO, or a user could undo date_text alone and
  // leave the structured fields contradicting it. One groupId per re-parse,
  // generated only when a date was actually supplied — eventRepo.update
  // tags just the five date-field revisions with it (see DATE_FIELD_KEYS),
  // never an unrelated field (placeText/description) changed in this same call.
  const dateFields = input.date !== undefined ? dateFieldsFor(input.date.text) : undefined
  const groupId = dateFields !== undefined ? crypto.randomUUID() : undefined

  const patch: EventPatch = {
    ...(dateFields ?? {}),
    ...(placeId !== undefined ? { placeId } : {}),
    ...(fromPlaceId !== undefined ? { fromPlaceId } : {}),
    ...(input.description !== undefined ? { description: normalizeText(input.description) } : {}),
    ...(input.isUncertain !== undefined ? { isUncertain: input.isUncertain } : {}),
  }

  const row = await eventRepo.update(tx, input.eventId, patch, ctx.user.id, groupId)
  return { eventId: row.id }
}

export async function updateEventAction(
  slug: string, input: UpdateEventInput,
): Promise<ActionResult<{ eventId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _updateEvent(ctx, tx, input)))
}

// ---- softDeletePerson ----

export type SoftDeletePersonInput = { personId: string }

async function _softDeletePerson(
  ctx: MemberCtx, tx: TenantTx, input: SoftDeletePersonInput,
): Promise<{ personId: string }> {
  // Task 7 invariant: every writer of a graph-relevant column takes the
  // per-tenant lock. person.deleted_at is one — undo takes this same lock to
  // restore it (undo.ts's targetsGraph), and the cycle guard is deliberately
  // soft-delete-inclusive, so a removal racing a relationship write must
  // serialize like any other graph mutation. Benign today (removing a person
  // can't close a cycle the guard would have caught) but the invariant is
  // only useful if it is actually true.
  await lockTenantGraph(tx, ctx.tenantId)
  await personRepo.softDelete(tx, input.personId, ctx.user.id)
  return { personId: input.personId }
}

export async function softDeletePersonAction(
  slug: string, input: SoftDeletePersonInput,
): Promise<ActionResult<{ personId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _softDeletePerson(ctx, tx, input)))
}

// Test-only re-exports: the pure internals, driven directly with a
// hand-built ctx inside withTenant() in tests/actions-person.test.ts (same
// pattern Task 3 used for _requireMemberForToken).
export {
  _createPerson, _updatePerson, _addName, _setPreferredName, _addEvent, _updateEvent, _softDeletePerson,
}
