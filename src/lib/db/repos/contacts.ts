import { and, eq, isNull, or, sql } from 'drizzle-orm'
import { contactMethod, contactAccess, person } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'
import { actorId, attribution, type Actor } from './actor'
import { mayReadContact, type ContactViewer } from '../queries/contact-permissions'
import {
  encryptContactValue, decryptContactValue, hashContactValue, normalizePhoneE164,
} from '@/lib/crypto/contact-crypto'
import { normalizeSocialProfile, type SocialPlatform } from '@/lib/domain/social-handles'

/** The viewer may not read this contact. Distinct from "not found" so the
 *  action layer can turn it into a message without guessing. */
export class ContactAccessDenied extends Error {}

/** The value normalised to nothing. Its own class, like ContactAccessDenied,
 *  so src/lib/actions/contacts.ts can pass the message through verbatim
 *  instead of letting wrapAction replace it with the generic "something went
 *  wrong" — this layer cannot throw ActionError itself, because
 *  src/lib/db/** must never import src/lib/actions/** (pinned by
 *  tests/import-boundary.test.ts). */
export class BlankContactValue extends Error {}

/** One message for all seven types, deliberately not seven per-type strings:
 *  the contact-type labels live in the app layer, and a second copy down here
 *  would be free to drift from them. It says what failed and what to do, which
 *  is all a blank field needs. */
const BLANK_CONTACT_MESSAGE = 'Enter a value — a blank contact detail cannot be saved.'

/** A contact whose normalised value is empty is not a contact.
 *
 *  Checked AFTER normalize(), not on the raw input, because normalization is
 *  what decides emptiness: ' ' trims to '' for ADDRESS, and
 *  normalizePhoneE164('') returns '' since it stopped refusing anything
 *  (2026-08-13). Checking the raw string would let whitespace through for
 *  every type that trims.
 *
 *  This is the single guard for all seven types, replacing the per-type
 *  accident that used to cover phone alone. The three social types never
 *  reach it: normalizeSocialProfile throws SocialHandleError on empty input
 *  first, with a message naming the platform ("Enter the LinkedIn handle or
 *  the full profile link.") that is strictly better than this one. Do not
 *  "fix" that by hoisting this check above normalize() — that would replace
 *  three good messages with one generic one. */
function assertNotBlank(value: string): void {
  if (value.trim() === '') throw new BlankContactValue(BLANK_CONTACT_MESSAGE)
}

export type ContactMethod = typeof contactMethod.$inferSelect

const SOCIAL_TYPES = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM'] as const

function isSocial(type: ContactMethod['type']): type is SocialPlatform {
  return (SOCIAL_TYPES as readonly string[]).includes(type)
}

// Normalization IS the dedupe rule: value_hash is what contact_tenant_hash_idx
// indexes, so two spellings of one profile must land on one string here or they
// become two rows that no UI can reconcile.
function normalize(type: ContactMethod['type'], rawValue: string): string {
  if (type === 'PHONE_MOBILE' || type === 'PHONE_HOME') return normalizePhoneE164(rawValue)
  if (type === 'EMAIL') return rawValue.trim().toLowerCase()
  if (isSocial(type)) return normalizeSocialProfile(type, rawValue)
  return rawValue.trim()
}

/** Is this person still on the tree?
 *
 *  Contact reads are gated on it, and that is NOT redundant with the person
 *  page 404ing. `getPersonBundleForDetails` (db/queries/profile.ts) skips the
 *  `isNull(deletedAt)` gate on purpose, so the details page of a REMOVED
 *  person still renders — that is how the "Removed — Undo?" banner works. Its
 *  Contacts tab therefore called listForPerson for a person who is off the
 *  tree, and got their contacts back: rendered, masked, with a working Reveal
 *  button. Combined with D5 (contact ids are enumerable at _updateContact),
 *  removal left someone's phone number readable to any member holding a stale
 *  link.
 *
 *  Filtering HERE rather than suppressing every row at delete time is
 *  deliberate: it is undo-safe by construction. Restoring the person restores
 *  their contacts with no record of which rows a removal touched — the
 *  bookkeeping a suppress-on-delete cascade would need, and get wrong, because
 *  contactRepo.suppress is idempotent and stamps its own timestamp per row.
 *  A takedown still suppresses the rows as well (see the takedown spec): that
 *  is defence in depth, so a future regression in a read path cannot
 *  re-expose someone who asked to be forgotten.
 *
 *  Exported: stories.ts's listForPerson reuses this exact predicate rather
 *  than writing a second copy of it (Task 8 §3.6) — one liveness rule, not
 *  two that can drift. */
export async function personIsLive(tx: TenantTx, personId: string): Promise<boolean> {
  const [row] = await tx.select({ deletedAt: person.deletedAt })
    .from(person).where(eq(person.id, personId))
  return row !== undefined && row.deletedAt === null
}

export const contactRepo = {
  /** The row itself, suppressed or not, for permission checks before a write. */
  async get(tx: TenantTx, id: string): Promise<ContactMethod | undefined> {
    const [row] = await tx.select().from(contactMethod).where(eq(contactMethod.id, id))
    return row
  },

  async add(tx: TenantTx, input: {
    tenantId: string; personId: string; type: ContactMethod['type'];
    rawValue: string; visibility?: ContactMethod['visibility']; addedBy: Actor;
    sourceId?: string;
  }): Promise<ContactMethod> {
    const value = normalize(input.type, input.rawValue)
    assertNotBlank(value)
    const [row] = await tx.insert(contactMethod).values({
      tenantId: input.tenantId, personId: input.personId, type: input.type,
      valueEncrypted: encryptContactValue(value),
      valueHash: hashContactValue(input.tenantId, value),
      visibility: input.visibility ?? 'MEMBERS',
      addedBy: actorId(input.addedBy), createdBy: actorId(input.addedBy),
      sourceId: input.sourceId,
    }).returning()
    return row
  },

  /** Edits a contact's value, its visibility, or both.
   *
   *  `rawValue: null` means "leave the stored value alone" — the correction
   *  path for an over-shared contact must not require retyping a secret the
   *  editor may not even be able to read (a curator narrowing someone's
   *  address has no business having to type it again to do so). `visibility:
   *  undefined` means the same for visibility, so an existing caller passing
   *  neither still behaves exactly as before.
   *
   *  Both changes go into ONE UPDATE and one recordRevisions call, so a
   *  value-and-visibility edit is one logical change in the feed rather than
   *  two rows a reader has to correlate. recordRevisions drops keys whose
   *  before and after match, so visibility only appears when it moved.
   *
   *  A `visibility` change carries a PRECONDITION this method does not
   *  enforce: the actor must be permitted to READ the row (mayReadContact).
   *  Without it a curator can widen a SELF contact they may not read and then
   *  reveal it — that escalation was live in fb739fd and is defect instance 7
   *  in docs/GATE-contacts.md. Enforcement lives in _updateContact
   *  (src/lib/actions/contacts.ts), and deliberately not here: this layer
   *  takes no viewer and has no session, in keeping with every other repo
   *  method — reveal() is the sole exception and only because its permission
   *  check, its decrypt and its contact_access row must share one
   *  transaction. Do NOT add the check here. DO make sure any new caller
   *  that can set `visibility` goes through the action, or applies
   *  mayReadContact itself; a caller reading only this signature would not
   *  otherwise know the rule exists, which is why it is written down. */
  async update(
    tx: TenantTx, id: string, rawValue: string | null, actor: Actor,
    visibility?: ContactMethod['visibility'],
  ): Promise<ContactMethod> {
    const [before] = await tx.select().from(contactMethod).where(eq(contactMethod.id, id))
    if (!before) throw new Error(`contact ${id} not found in tenant scope`)
    const value = rawValue === null ? null : normalize(before.type, rawValue)
    // null is "leave the stored value alone" and must stay exempt — the
    // visibility-only edit path passes it on purpose. Only a value the caller
    // actually supplied can be blank.
    if (value !== null) assertNotBlank(value)
    const [after] = await tx.update(contactMethod).set({
      ...(value === null ? {} : {
        valueEncrypted: encryptContactValue(value),
        // before.tenantId, not a caller argument: `before` was read through the
        // tenant-scoped tx, so it is the row's own tenant by construction. A
        // caller-supplied tenant here could hash one tree's value under
        // another's key.
        valueHash: hashContactValue(before.tenantId, value),
      }),
      ...(visibility === undefined ? {} : { visibility }),
      updatedAt: new Date(),
    }).where(eq(contactMethod.id, id)).returning()
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'contact_method', recordId: id,
      before: { valueHash: before.valueHash, visibility: before.visibility },
      after: { valueHash: after.valueHash, visibility: after.visibility },
      ...attribution(actor), redact: true,
    })
    return after
  },

  /** Decrypts one contact for one viewer and records the access.
   *
   *  The permission check and the log are in the same transaction as the
   *  decrypt on purpose: a reveal that returns a value without a log row, or a
   *  log row for a value that was refused, are both worse than either failing. */
  async reveal(tx: TenantTx, id: string, viewer: ContactViewer): Promise<string> {
    const [row] = await tx.select().from(contactMethod)
      .where(and(eq(contactMethod.id, id), isNull(contactMethod.suppressedAt)))
    if (!row) throw new ContactAccessDenied(`contact ${id} not available in tenant scope`)
    // Before the permission check, not after: a removed person's contacts are
    // not readable by anyone, so this is not a question about the viewer.
    if (!(await personIsLive(tx, row.personId))) {
      throw new ContactAccessDenied(`contact ${id} belongs to a person removed from the tree`)
    }
    if (!mayReadContact(row, viewer)) {
      throw new ContactAccessDenied(`viewer may not read contact ${id}`)
    }
    await tx.insert(contactAccess).values({
      tenantId: row.tenantId, contactId: row.id, viewerId: viewer.userId,
    })
    return decryptContactValue(Buffer.from(row.valueEncrypted))
  },

  /** Plaintext for building a mask. Deliberately does NOT write contact_access:
   *  rendering a masked row is not a reveal, and logging it would drown the
   *  real reveals. Callers must already have authorized the row — this method
   *  performs no check, which is why it takes a row rather than an id. */
  async maskSourceFor(_tx: TenantTx, row: ContactMethod): Promise<string> {
    return decryptContactValue(Buffer.from(row.valueEncrypted))
  },

  /** Every contact on `personId` that `viewer` may read.
   *
   *  The viewer argument is REQUIRED, not optional with a permissive default:
   *  an optional viewer is a caller's chance to forget it and silently receive
   *  every row. The predicate here must stay equivalent to mayReadContact in
   *  db/queries/contact-permissions.ts — tests/contact-visibility.test.ts
   *  asserts the two agree row for row. */
  async listForPerson(
    tx: TenantTx, personId: string, viewer: ContactViewer,
  ): Promise<ContactMethod[]> {
    if (!(await personIsLive(tx, personId))) return []
    const isOwner = viewer.personId !== null && viewer.personId === personId
    return tx.select().from(contactMethod).where(and(
      eq(contactMethod.personId, personId),
      isNull(contactMethod.suppressedAt),
      isOwner ? sql`true` : or(
        eq(contactMethod.visibility, 'MEMBERS'),
        viewer.role === 'CURATOR' ? eq(contactMethod.visibility, 'CURATORS') : sql`false`,
      ),
    ))
  },

  /** Unfiltered, for tests and for the suppress path (which may act on a row
   *  the actor cannot read — see mayReadContact's note on curators and SELF).
   *  Never call this from a page: tests/import-boundary.test.ts forbids it. */
  async _listForPersonUnfiltered(tx: TenantTx, personId: string): Promise<ContactMethod[]> {
    return tx.select().from(contactMethod).where(and(
      eq(contactMethod.personId, personId), isNull(contactMethod.suppressedAt),
    ))
  },

  /** Removal is suppression: contact_method has auditCols but no
   *  softDeleteCols, so there is no deleted_at here. suppressed_at is what the
   *  read filter already honours, and it stays reversible. */
  async suppress(tx: TenantTx, id: string, actor: Actor): Promise<void> {
    const [before] = await tx.select().from(contactMethod).where(eq(contactMethod.id, id))
    if (!before) throw new Error(`contact ${id} not found in tenant scope`)
    if (before.suppressedAt !== null) return
    const now = new Date()
    await tx.update(contactMethod)
      .set({ suppressedAt: now, suppressedBy: actorId(actor), updatedAt: now })
      .where(eq(contactMethod.id, id))
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'contact_method', recordId: id,
      before: { suppressedAt: null }, after: { suppressedAt: now.toISOString() },
      ...attribution(actor), redact: true,
    })
  },

  /** The inverse of suppress, for retractTakedown only.
   *
   *  Idempotent in the same shape: a row that is not suppressed returns
   *  without writing, so a retraction cannot manufacture a revision claiming
   *  it restored something that was never hidden.
   *
   *  redact: true like suppress, and for the same reason — a contact_method
   *  revision must never carry the value, and undo must keep refusing these
   *  rows at the CONTACT_UNDO_ERROR gate. */
  async unsuppress(tx: TenantTx, id: string, actor: Actor): Promise<void> {
    const [before] = await tx.select().from(contactMethod).where(eq(contactMethod.id, id))
    if (!before) throw new Error(`contact ${id} not found in tenant scope`)
    if (before.suppressedAt === null) return
    const now = new Date()
    await tx.update(contactMethod)
      .set({ suppressedAt: null, suppressedBy: null, updatedAt: now })
      .where(eq(contactMethod.id, id))
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'contact_method', recordId: id,
      before: { suppressedAt: before.suppressedAt.toISOString() }, after: { suppressedAt: null },
      ...attribution(actor), redact: true,
    })
  },
}
