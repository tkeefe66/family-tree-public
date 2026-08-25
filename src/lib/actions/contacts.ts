import { lockTenantGraph, type TenantTx } from '@/lib/db/tenant'
import { contactRepo, type ContactMethod } from '@/lib/db/repos'
import { ContactAccessDenied, BlankContactValue } from '@/lib/db/repos/contacts'
import {
  mayReadContact, mayWriteContactsOn, type ContactViewer,
} from '@/lib/db/queries/contact-permissions'
import { SocialHandleError } from '@/lib/domain/social-handles'
import { requireLivePerson } from './person'
import {
  runInTenant, wrapAction, ActionError, type ActionResult, type MemberCtx,
  _runInTenantForToken,
} from './context'

/** MemberCtx is the session's shape; ContactViewer is the permission layer's.
 *  One conversion, here, so no caller assembles a viewer by hand and gets a
 *  field wrong. */
export function viewerFromCtx(ctx: MemberCtx): ContactViewer {
  return { userId: ctx.user.id, role: ctx.role, personId: ctx.linkedPersonId }
}

function assertMayWrite(personId: string, ctx: MemberCtx): void {
  if (mayWriteContactsOn(personId, viewerFromCtx(ctx))) return
  throw new ActionError('Only a curator can change contact details for someone else.')
}

/** The refusal for every path that turns on whether the caller may READ a
 *  particular row. Shared by _revealContact and by _updateContact's visibility
 *  guard rather than written twice, so a second string cannot drift into
 *  saying something the first does not.
 *
 *  IT BUYS A DIFFERENT PROPERTY AT EACH SITE, and the difference matters
 *  enough to state, because an earlier version of this comment claimed the
 *  stronger one at both and was wrong:
 *
 *  - At _revealContact it does conceal EXISTENCE. That function has no
 *    earlier "no such contact" branch: a missing row and a refused row both
 *    raise ContactAccessDenied and land here, so the two are indistinguishable
 *    and an unauthorized viewer cannot confirm a contact is there.
 *
 *  - At _updateContact it does NOT conceal existence, and must not be relied
 *    on to. That function throws 'That contact detail no longer exists.'
 *    for an absent or suppressed id BEFORE the visibility guard runs, so an
 *    existing-but-unreadable row and a nonexistent one already give different
 *    messages. What the uniform refusal buys there is that a caller cannot
 *    learn an unreadable row's VISIBILITY SETTING — every one of MEMBERS,
 *    CURATORS and SELF takes the same path to the same string, which is why
 *    the guard runs ahead of the "nothing to save" comparison.
 *
 *  The weaker property is not a hole. Contact ids are already enumerable at
 *  this action by other means — a value-only edit carries no visibility key,
 *  so it skips the guard entirely and succeeds on any existing row a curator
 *  may write (tests/actions-contacts.test.ts pins that deliberately). Hiding
 *  existence in the error message while a neighbouring code path confirms it
 *  would be theatre. Rely on the visibility property here; rely on the
 *  existence property only at reveal. */
const CONTACT_ACCESS_DENIED = 'You do not have access to that contact detail.'

/** SocialHandleError and BlankContactValue messages are written for the person
 *  typing, so they pass through verbatim. Anything else stays generic —
 *  wrapAction's default.
 *
 *  BlankContactValue covers all seven types from one place in contactRepo
 *  (2026-08-13), which is why there is no per-type branch here. It cannot
 *  double-report with SocialHandleError: for the three social platforms
 *  normalizeSocialProfile throws first, so an empty handle still gets its own
 *  platform-named message and never reaches the blank guard.
 *
 *  A PhoneNumberError branch sat beside this one until 2026-08-13 and is gone
 *  with the class: normalizePhoneE164 now stores whatever it cannot parse
 *  rather than refusing it, so there was no longer anything to convert. Do not
 *  widen this to ContactCryptoError to "cover phones again" — masterKey() and
 *  decryptContactValue() throw that parent with operational messages
 *  ('CONTACT_ENCRYPTION_KEY is not set') that must never reach a relative's
 *  screen; the phone branch matched the subclass for exactly that reason.
 *
 *  Social handles are still refused, and deliberately: a mistyped handle is a
 *  link that goes nowhere, correctable only by the person who typed it, while
 *  a phone number is a value the profile shows back and anyone can fix. */
function asUserFacing<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((e) => {
    if (e instanceof SocialHandleError) throw new ActionError(e.message)
    if (e instanceof BlankContactValue) throw new ActionError(e.message)
    throw e
  })
}

// ---- addContact ----

export type AddContactInput = {
  personId: string
  type: ContactMethod['type']
  rawValue: string
  visibility?: ContactMethod['visibility']
  sourceId?: string
}

async function _addContact(
  ctx: MemberCtx, tx: TenantTx, input: AddContactInput,
): Promise<{ contactId: string }> {
  assertMayWrite(input.personId, ctx)
  // Takedown's cascade (src/lib/actions/takedown.ts) suppresses every contact
  // on a person inside one transaction that holds this same per-tenant lock.
  // Without it, under READ COMMITTED, an addContact committing between the
  // cascade's read of a person's contacts and its commit could leave a live,
  // unsuppressed row on a taken-down person — outside takedown_contact, so a
  // later retraction would never find it either. Taken after the cheap,
  // read-free assertMayWrite check above and before requireLivePerson (the
  // first read this write depends on), matching family.ts's ordering.
  await lockTenantGraph(tx, ctx.tenantId)
  await requireLivePerson(tx, input.personId)
  const row = await asUserFacing(() => contactRepo.add(tx, {
    tenantId: ctx.tenantId,
    personId: input.personId,
    type: input.type,
    rawValue: input.rawValue,
    visibility: input.visibility ?? 'MEMBERS',
    addedBy: ctx.user.id,
    sourceId: input.sourceId,
  }))
  return { contactId: row.id }
}

export async function addContactAction(
  slug: string, input: AddContactInput,
): Promise<ActionResult<{ contactId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _addContact(ctx, tx, input)))
}

// ---- updateContact ----

/** Both fields are optional and at least one must be present.
 *
 *  `visibility` is here because without it an over-shared contact could never
 *  be narrowed — MEMBERS was a permanent choice made at create time, and the
 *  only escape (remove and re-add) is not reversible, which the form's confirm
 *  dialog used to claim it was. Whether a contact is visible to the whole
 *  family is the single most consequential thing about it, so it has to be the
 *  most correctable.
 *
 *  `rawValue` became optional at the same time: narrowing visibility must not
 *  require retyping the value. Blank/whitespace is treated as "not supplied",
 *  because that is what an untouched form field posts. */
export type UpdateContactInput = {
  contactId: string
  rawValue?: string
  visibility?: ContactMethod['visibility']
}

async function _updateContact(
  ctx: MemberCtx, tx: TenantTx, input: UpdateContactInput,
): Promise<null> {
  // Same race and same fix as _addContact's comment: taken here, before the
  // very first read, because unlike _addContact there is no cheap read-free
  // check to run ahead of it — assertMayWrite below needs existing.personId,
  // so the read this write depends on IS the first statement.
  await lockTenantGraph(tx, ctx.tenantId)
  const existing = await contactRepo.get(tx, input.contactId)
  if (!existing || existing.suppressedAt !== null) {
    throw new ActionError('That contact detail no longer exists.')
  }
  // Unchanged, and still ahead of every write: widening or narrowing who can
  // see a contact is a write on that person's contacts like any other.
  assertMayWrite(existing.personId, ctx)

  // MAY-WRITE IS NOT ENOUGH FOR VISIBILITY. mayWriteContactsOn returns true
  // for any curator on anyone, and contactRepo.get above is deliberately
  // unfiltered — so with only that check a curator could take a SELF contact
  // they are forbidden to read, widen it to MEMBERS, and then reveal it.
  // That was live in fb739fd, introduced by making visibility editable at
  // all, and demonstrated end to end by this wave's re-review: reveal
  // refused, visibility changed, same curator then read the value. It
  // defeats the entire reason SELF exists.
  //
  // The rule, per the owner: you may change a contact's visibility only if
  // you may currently READ it. Expressed with mayReadContact — the same
  // predicate that governs listForPerson and reveal — so there is one rule
  // here, not a second one written to agree with it and free to drift.
  //
  // This deliberately does NOT extend to suppression. A curator may still
  // suppress a row they cannot read, which is the documented, accepted cost
  // recorded on mayReadContact. The two are not the same act: suppressing is
  // destructive and hands the curator nothing, while widening is
  // ACQUISITIVE — it converts a value the owner deliberately withheld into
  // one the curator can read. Collapsing them would either re-open this
  // escalation or silently remove a curator's ability to clean up.
  //
  // Checked BEFORE the no-op comparison below, on purpose: a curator who
  // submitted each visibility in turn and watched for 'Nothing to save'
  // could otherwise learn an unreadable row's current visibility. Every
  // visibility attempt on an unreadable row must produce the same refusal.
  // That — not concealing the row's existence — is what the shared message
  // buys at THIS action; the existence check above has already answered
  // that question, deliberately. See CONTACT_ACCESS_DENIED.
  if (input.visibility !== undefined && !mayReadContact(existing, viewerFromCtx(ctx))) {
    throw new ActionError(CONTACT_ACCESS_DENIED)
  }

  const rawValue = input.rawValue !== undefined && input.rawValue.trim() !== ''
    ? input.rawValue
    : null
  // "Nothing to save" has to compare against the STORED row, not just look
  // for absent keys. The form always renders the visibility select, so
  // input.visibility is never undefined from the UI and an absent-keys check
  // was unreachable there: a blank submit ran a same-value UPDATE, bumped
  // updated_at, wrote no revision (recordRevisions drops unchanged fields)
  // and reported success. It belongs here rather than in the form because
  // only this layer holds the current row — the client would have to guess,
  // and a stale guess is exactly how a real edit gets swallowed as a no-op.
  const visibilityChanges = input.visibility !== undefined
    && input.visibility !== existing.visibility
  if (rawValue === null && !visibilityChanges) {
    throw new ActionError('Nothing to save — enter a new value, or change who can see this.')
  }
  await asUserFacing(() => contactRepo.update(
    tx, input.contactId, rawValue, ctx.user.id, input.visibility,
  ))
  return null
}

export async function updateContactAction(
  slug: string, input: UpdateContactInput,
): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _updateContact(ctx, tx, input)))
}

// ---- suppressContact ----

export type SuppressContactInput = { contactId: string }

async function _suppressContact(
  ctx: MemberCtx, tx: TenantTx, input: SuppressContactInput,
): Promise<null> {
  // Same race and same fix as _addContact's comment. First statement, for the
  // same reason as _updateContact: assertMayWrite below needs existing, so
  // there is no cheap read-free check to take the lock ahead of.
  await lockTenantGraph(tx, ctx.tenantId)
  const existing = await contactRepo.get(tx, input.contactId)
  if (!existing) throw new ActionError('That contact detail no longer exists.')
  assertMayWrite(existing.personId, ctx)
  await contactRepo.suppress(tx, input.contactId, ctx.user.id)
  return null
}

export async function suppressContactAction(
  slug: string, input: SuppressContactInput,
): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _suppressContact(ctx, tx, input)))
}

// ---- revealContact ----

export type RevealContactInput = { contactId: string }

async function _revealContact(
  ctx: MemberCtx, tx: TenantTx, input: RevealContactInput,
): Promise<{ value: string }> {
  try {
    const value = await contactRepo.reveal(tx, input.contactId, viewerFromCtx(ctx))
    return { value }
  } catch (e) {
    // One message for "refused" and "does not exist" alike: distinguishing
    // them tells an unauthorized viewer that the contact is there. Shared
    // with _updateContact's visibility guard — see CONTACT_ACCESS_DENIED.
    if (e instanceof ContactAccessDenied) {
      throw new ActionError(CONTACT_ACCESS_DENIED)
    }
    throw e
  }
}

export async function revealContactAction(
  slug: string, input: RevealContactInput,
): Promise<ActionResult<{ value: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _revealContact(ctx, tx, input)))
}

// Test-only: proves revealContactAction's actual wiring — session lookup,
// membership resolution, and the tenant-scoped transaction — end to end, the
// same way person.ts's _createPersonForToken proves it for person creation
// (see that function's comment). Reveal is the one action in this file where
// that plumbing carries a security consequence rather than just a UX one: a
// viewer identity resolved wrongly here is simultaneously a wrong permission
// decision (contactRepo.reveal trusts viewerFromCtx(ctx) completely) AND a
// wrong contact_access row (the log records whichever userId ctx carried).
// addContactAction/updateContactAction/suppressContactAction carry no such
// double consequence, so — per this file's Task 6 ruling — they are
// exercised through their pure internals only.
export async function _revealContactForToken(
  token: string, slug: string, input: RevealContactInput,
): Promise<ActionResult<{ value: string }>> {
  return wrapAction(() => _runInTenantForToken(token, slug, (tx, ctx) => _revealContact(ctx, tx, input)))
}

// Test-only re-exports: the pure internals, driven directly with a
// hand-built ctx inside withTenant() in tests/actions-contacts.test.ts (same
// pattern src/lib/actions/person.ts uses for _createPerson et al.).
export {
  _addContact, _updateContact, _suppressContact, _revealContact,
}
