import { and, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { appUser, membership, tenant } from '@/lib/db/schema'
import { personRepo, takedownRepo } from '@/lib/db/repos'
import { getPersonBundle } from '@/lib/db/queries/profile'
import { withTenant, type TenantTx } from '@/lib/db/tenant'
import { createSession, type AppUser } from '@/lib/auth/sessions'
import {
  ActionError, wrapAction, runInTenant, requireMemberAction, type ActionResult, type MemberCtx,
} from '@/lib/actions/context'
import { inviteRepo, type InviteRow, type ListedInvite } from '@/lib/invites/repo'
import { type InviteStatus } from '@/lib/invites/status'
import { inviteEmail } from '@/lib/email/invite-mail'
import { sendMail } from '@/lib/email/mailer'
import { assertRateLimit } from '@/lib/rate-limit'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** How the accept link reaches the invitee.
 *
 * 'email' is the original path: the server mails it and no caller ever sees
 * the token. 'link' returns it to the SENDER instead, so they can text or mail
 * it themselves, and sends nothing.
 *
 * The difference is a security difference, not a convenience one. Under
 * 'email', delivery to the invited address is itself the proof that whoever
 * opens the link controls that address — acceptInvite creates an app_user
 * under invite.email on the strength of it, and previewInvite/acceptInvite are
 * written assuming that proof exists ("possession of the link proves control
 * of the invited address"). Under 'link' there is no such proof: the sender
 * vouches for the recipient. See D22 in docs/DEFERRALS-single-user.md. */
export type InviteDelivery = 'email' | 'link'

export async function _sendInvite(
  ctx: MemberCtx, tx: TenantTx,
  input: { personId: string; email?: string | null; deliver?: InviteDelivery },
): Promise<{ inviteId: string; link: string | null }> {
  const deliver: InviteDelivery = input.deliver ?? 'email'
  const typed = (input.email ?? '').trim().toLowerCase()

  // An OPEN invite is the link path with no address typed. The email path can
  // never be open — there would be nothing to send to — so the absence of an
  // address is an error there rather than a mode.
  const isOpen = deliver === 'link' && typed === ''
  if (!isOpen && !EMAIL_RE.test(typed)) {
    throw new ActionError('That does not look like an email address.')
  }

  // Fetched once, reused below for this gate and for the email's tenant name.
  // tenant is a no-RLS infra table, queried directly like membership/app_user
  // elsewhere in this file. D24 (docs/DEFERRALS-single-user.md): an open link
  // is a bearer token with no address to bind it to — closed for every tenant
  // created after 2026-08-23, grandfathered true only for tenants that
  // predate that migration. See
  // docs/superpowers/specs/2026-08-23-member-authority-cluster-design.md.
  const [tenantRow] = await db.select().from(tenant).where(eq(tenant.id, ctx.tenantId))
  if (isOpen && !tenantRow?.legacyOpenInvites) {
    throw new ActionError('This tree requires an email address on every invite.')
  }

  // Null from here down, never '': it is what reaches the column, and the
  // guards below rely on SQL equality MISSING for open invites.
  const email: string | null = isOpen ? null : typed

  // Standing rule: verify every client-supplied id through a TENANT-SCOPED read
  // before any insert. The FK on invite.person_id bypasses RLS, so it would
  // happily accept another tenant's person; this read is the real boundary.
  const target = await personRepo.get(tx, input.personId)
  if (!target) throw new ActionError('That person is not in this family tree.')
  if (target.deletedAt !== null) {
    throw new ActionError('That person was removed from the tree — restore them first.')
  }
  // Defence in depth, alongside the deletedAt guard rather than instead of it:
  // the cascade (_takedownPerson) soft-deletes, so deletedAt is what actually
  // fires today. This backstop is for the state deletedAt cannot see —
  // retractTakedown (Task 7) can make a taken-down person live again while a
  // takedown row is still live for some other reason, and this is the guard
  // that survives that. takedownRepo is the only reader of `takedown` — see
  // its header comment — so this goes through liveFor rather than an inline
  // query.
  if (await takedownRepo.liveFor(tx, input.personId)) {
    throw new ActionError('That person was removed from the tree — restore them first.')
  }

  const alreadyLinked = await inviteRepo.linkedMemberFor(ctx.tenantId, input.personId)
  if (alreadyLinked) throw new ActionError('Someone has already joined as that person.')

  const [existingUser] = email === null
    ? []
    : await db.select().from(appUser).where(eq(appUser.email, email))
  if (existingUser) {
    // Tenant belongs in the WHERE, not a post-hoc comparison: a user can hold
    // memberships in several tenants (membershipsFor in auth/current.ts orders
    // by joined_at for exactly this reason — an unordered `[0]` row is not
    // deterministically THIS tenant's membership). Filtering here means the
    // right row, if any, is the only one that can come back.
    const [alreadyMember] = await db.select().from(membership).where(and(
      eq(membership.userId, existingUser.id),
      eq(membership.tenantId, ctx.tenantId),
    ))
    if (alreadyMember) {
      throw new ActionError('That person is already a member of this tree.')
    }
  }

  // Both branches enforce the same rule — one live invite per slot — but the
  // slot differs. An addressed invite is unique per (tenant, email); an open
  // one names no address, so its slot is the PERSON. Mirrors the two partial
  // unique indexes, deliberately: the index is the real guarantee and this
  // check exists to turn a duplicate-key error into a sentence.
  const outstanding = email === null
    ? await inviteRepo.findPendingOpenForPerson(ctx.tenantId, input.personId)
    : await inviteRepo.findPendingForEmail(ctx.tenantId, email)
  if (outstanding) {
    throw new ActionError(email === null
      ? 'There is already a live invite link for that person — cancel it first, or use “New link” on the Invites page to replace it.'
      : 'That address has already been invited — revoke it first.')
  }

  // Past the guard above, any surviving unconsumed/unrevoked invite for this
  // address is necessarily EXPIRED. It still occupies invite_live_email_unique
  // (expiry can't be in an index predicate), so retire it before issuing the
  // replacement — otherwise a perfectly reasonable re-invite hits a duplicate
  // key. The retired row stays visible in the curator's list as cancelled,
  // which is what superseding it amounts to.
  if (email === null) {
    await inviteRepo.retireStaleOpenForPerson(ctx.tenantId, input.personId, ctx.user.id)
  } else {
    await inviteRepo.retireStaleForEmail(ctx.tenantId, email, ctx.user.id)
  }

  // Per inviting user, not per recipient: stops one member mass-mailing from
  // the tenant without letting a stranger lock out a legitimate address.
  await assertRateLimit(`invite:user:${ctx.user.id}`, 20, 3600, ctx.tenantId)

  const { id, token } = await inviteRepo.create({
    tenantId: ctx.tenantId, personId: input.personId, email, invitedBy: ctx.user.id,
  })

  const bundle = await getPersonBundle(tx, input.personId)
  const preferred = bundle?.names.find((n) => n.isPreferred) ?? bundle?.names[0]
  const personLabel = [preferred?.given, preferred?.surname].filter(Boolean).join(' ') || 'a relative'

  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000'
  const link = `${baseUrl}/invite/accept?token=${token}`

  if (deliver === 'link') {
    // No sendMail, and deliberately no log line either. This return value is
    // the only moment the raw token exists in plaintext anywhere — the row
    // holds sha256(token) and nothing else — so it goes to the caller and to
    // nowhere that persists.
    return { inviteId: id, link }
  }

  const mail = inviteEmail({
    link,
    tenantName: tenantRow?.name ?? 'family',
    inviterName: ctx.user.displayName ?? 'A relative',
    personName: personLabel,
  })
  if (email === null) {
    // Unreachable: `isOpen` requires deliver === 'link', and that branch
    // returned above. A plain Error rather than an ActionError on purpose —
    // there is no sentence to show a user here, only a broken invariant.
    throw new Error('_sendInvite: open invite reached the email delivery path')
  }
  await sendMail({ to: email, ...mail })

  // null, not the link: the email path has no reason to hand the token back,
  // and returning it anyway would put a live credential into every caller's
  // result — including submitInvite's, which is serialized to the browser.
  return { inviteId: id, link: null }
}

export async function sendInviteAction(
  slug: string,
  input: { personId: string; email?: string | null; deliver?: InviteDelivery },
): Promise<ActionResult<{ inviteId: string; link: string | null }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _sendInvite(ctx, tx, input)))
}

// ---------------------------------------------------------------------------
// Accepting an invite. Everything below runs for a visitor who has no session
// and no tenant context yet, so none of it may consult ctx/cookies — see
// acceptInvite's header comment for why that is a security property, not an
// inconvenience.
// ---------------------------------------------------------------------------

export type InvitePreview = {
  inviteId: string; tenantName: string; inviterName: string; personName: string
  /** null for an OPEN invite. The accept page branches on it: an addressed
   *  invite can say "Sent to alice@…", an open one has nothing to say and must
   *  ask the visitor to sign in instead. */
  email: string | null
}

// One message for every unusable token. Distinguishing "unknown" from "already
// used" from "expired" would let someone probe which tokens ever existed.
const DEAD_TOKEN = 'That invite link is no longer valid. Ask whoever invited you for a new one.'

// Shared by the read guard in loadUsableInvite and the storage-layer backstop
// in acceptInvite: from the invitee's side both are the same situation, and
// they must not drift into two different explanations of it.
const LINKED_PERSON_TAKEN = 'Someone has already joined as that person.'

// Deliberately says nothing about WHICH person the account is already tied to:
// the invitee has not proved they may know anything about this tree beyond the
// person they were invited as.
const ALREADY_JOINED_AS_ANOTHER =
  'You have already joined this family tree as someone else. Ask whoever invited you to sort it out.'

// Shared by the PENDING pre-check in _revokeInvite and its post-UPDATE
// backstop, so the two explanations of one situation cannot drift.
const INVITE_GONE = 'That invite no longer exists.'
const alreadyInState = (status: InviteStatus) =>
  new ActionError(`That invite is already ${status.toLowerCase()}.`)

/** Loads an invite and re-runs the send-time guards. The tree can change in the
 * days between sending and accepting, so a person who has since been removed or
 * claimed must fail HERE, not only at send. */
export async function loadUsableInvite(token: string): Promise<{ row: InviteRow; existing: AppUser | undefined }> {
  const row = await inviteRepo.findByToken(token)
  // status is derived from the row's own timestamps, so this single check
  // covers consumed, revoked AND expired — there is no fourth usable state.
  if (!row || row.status !== 'PENDING') throw new ActionError(DEAD_TOKEN)

  // Same DEAD_TOKEN as every other unusable-token case, deliberately: a
  // suspended tenant is the same kind of thing this function already hides
  // (see the module comment above DEAD_TOKEN) — distinguishing it would let
  // a caller tell "suspended" apart from "expired"/"consumed"/"revoked".
  const [tenantRow] = await db.select({ status: tenant.status }).from(tenant)
    .where(eq(tenant.id, row.tenantId))
  if (tenantRow?.status === 'SUSPENDED') throw new ActionError(DEAD_TOKEN)

  // tenantId comes from the invite row, never from the caller — a
  // caller-supplied tenant here would be a tenancy escape. Both the person
  // read and the takedown read happen inside this ONE withTenant call —
  // same reasoning as listWhere in invites/repo.ts: a second withTenant here
  // would be a second round trip that could straddle a concurrent
  // retraction, reading person state in one transaction and takedown state
  // in another.
  const { person, takenDown } = await withTenant(row.tenantId, async (tx) => {
    const person = await personRepo.get(tx, row.personId)
    // takedownRepo is the only reader of `takedown` (see its header
    // comment), so this goes through liveFor rather than an inline query.
    // Only worth asking when a person came back — an absent row means the
    // DEAD_TOKEN branch below fires regardless.
    const takenDown = person ? (await takedownRepo.liveFor(tx, row.personId)) !== undefined : false
    return { person, takenDown }
  })
  // personRepo.get is unfiltered: it returns soft-deleted rows too, so a row
  // coming back is not proof the person is live. deletedAt is checked
  // explicitly, exactly as _sendInvite does.
  if (!person) throw new ActionError(DEAD_TOKEN)
  if (person.deletedAt !== null) {
    // Task 8b (R13): this used to say "That person was removed from the
    // tree. Ask whoever invited you." — a DIFFERENT message from DEAD_TOKEN's,
    // reachable by an unauthenticated stranger on the public /invite/accept
    // route holding nothing but a stale token. That distinction was itself
    // the leak: it told them both that the person exists in some tree AND
    // that they left it, an unauthenticated existence oracle Q4 forbids.
    // Byte-identical to DEAD_TOKEN now, and tests/takedown-readpaths-2.test.ts
    // asserts that literally, so a future edit to either string cannot
    // reintroduce the distinction without going red.
    throw new ActionError(DEAD_TOKEN)
  }
  // Defence in depth, alongside the deletedAt guard above rather than after
  // the rest of this function's logic: deletedAt is what actually fires
  // today, because the cascade soft-deletes. This backstop is for the state
  // deletedAt cannot see — retractTakedown (Task 7) can restore person.
  // deleted_at to null while the request that produced it is still live for
  // some other reason (e.g. a takedown row was never retracted). Same
  // DEAD_TOKEN as above, for the same existence-oracle reason: this loader
  // is shared by the public, unauthenticated previewInvite as well as both
  // accept paths.
  if (takenDown) throw new ActionError(DEAD_TOKEN)

  const linked = await inviteRepo.linkedMemberFor(row.tenantId, row.personId)
  // An OPEN invite names no address, so there is no existing account to find
  // by one. Whoever accepts it brings their own identity — see
  // acceptOpenInvite — and the "already taken" check below then rests on
  // `linked` alone, which is the check that actually matters.
  const [existing] = row.email === null
    ? []
    : await db.select().from(appUser).where(eq(appUser.email, row.email))
  // Someone else already holds this person's identity. `linked === existing.id`
  // is the invited user themselves re-opening the link, which is harmless.
  if (linked && linked !== existing?.id) {
    throw new ActionError(LINKED_PERSON_TAKEN)
  }
  return { row, existing }
}

/** `ip` is optional only so the many existing callers in tests stay readable;
 *  omitting it does NOT exempt the caller — it keys the literal 'noip', the same
 *  rule clientIp() applies when the header is absent. A client that sends no
 *  forwarded-for is rate limited, not trusted. */
export async function previewInvite(token: string, ip?: string): Promise<InvitePreview> {
  // Before loadUsableInvite, deliberately. This endpoint needs no session and
  // costs six queries a call; refusing an attacker after doing the lookup would
  // still hand them the work they came for. Keyed per IP rather than per token
  // or globally: a token key is defeated by varying the token, and a global key
  // would let one attacker lock every real invitee out of joining.
  await assertRateLimit(`invite:preview:ip:${ip ?? 'noip'}`, 20, 3600)

  const { row } = await loadUsableInvite(token)
  const [tenantRow] = await db.select().from(tenant).where(eq(tenant.id, row.tenantId))
  const [inviter] = await db.select().from(appUser).where(eq(appUser.id, row.invitedBy))
  const bundle = await withTenant(row.tenantId, (tx) => getPersonBundle(tx, row.personId))
  const preferred = bundle?.names.find((n) => n.isPreferred) ?? bundle?.names[0]

  return {
    inviteId: row.id,
    tenantName: tenantRow?.name ?? 'this family tree',
    inviterName: inviter?.displayName ?? 'A relative',
    personName: [preferred?.given, preferred?.surname].filter(Boolean).join(' ') || 'a relative',
    email: row.email,
  }
}

/** True only for a unique violation on membership_linked_person_unique (the
 * partial index added in 0005) — deliberately NOT any 23505, because the same
 * insert can also collide on membership_pk (tenant_id, user_id), which means
 * something completely different and must not be reported as a claimed person.
 *
 * Walks the cause chain: drizzle wraps driver errors in some versions, so the
 * pg DatabaseError carrying `code`/`constraint` may sit one or more levels
 * down rather than at the top. */
function isLinkedPersonCollision(err: unknown): boolean {
  let current: unknown = err
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== 'object' || current === null) return false
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown }
    if (candidate.code === '23505' && candidate.constraint === 'membership_linked_person_unique') return true
    current = candidate.cause
  }
  return false
}

/** Possession of the link proves control of the invited address — the same
 * reasoning consumeMagicLink already relies on. So this binds to the INVITED
 * email and ignores whatever session is in the browser: adopting the current
 * session would let a signed-in user consume an invite addressed to someone
 * else and take that person's identity in the tree. That is why the signature
 * is a bare token: there is no ctx to be tempted by. */
export async function acceptInvite(token: string): Promise<{ userId: string; sessionToken: string }> {
  const { row, existing } = await loadUsableInvite(token)

  // An OPEN invite must never come through here. This function's whole
  // security argument is that it binds to invite.email and ignores the
  // browser's session; with no email there is nothing to bind to, and the
  // only way to proceed would be to adopt the session — exactly what the
  // header comment above refuses to do. acceptOpenInvite does that
  // deliberately, with the link itself as the authority, and says so.
  if (row.email === null) {
    throw new Error('acceptInvite: open invite must be accepted via acceptOpenInvite')
  }
  const invitedEmail = row.email

  let userId: string
  if (existing) {
    userId = existing.id
  } else {
    // Raw SQL, naming only the two columns this means, because drizzle's
    // insert builder emits EVERY column of the table in its column list —
    // "id", "google_sub", "password_hash", "created_at", "email_verified_at"
    // and all — with `default` placeholders. Postgres checks INSERT privilege
    // on every column NAMED, so the builder form needs privileges on columns
    // this code never sets, including the one the narrowing exists to protect.
    // tests/app-user-grants.test.ts bans the builder form permanently.
    const created = await db.execute(sql`
      INSERT INTO app_user (email, display_name)
      VALUES (${invitedEmail}, ${invitedEmail.split('@')[0]})
      RETURNING id`)
    userId = (created.rows[0] as { id: string }).id
  }

  // Tenant in the WHERE, not a post-hoc comparison — same reasoning as
  // _sendInvite: this user may hold memberships in several trees.
  const [already] = await db.select().from(membership).where(and(
    eq(membership.tenantId, row.tenantId), eq(membership.userId, userId)))

  if (!already) {
    try {
      await db.insert(membership).values({
        // Every field comes off the invite row. Nothing here is caller-supplied,
        // so there is no input to escalate a role or cross a tenant with.
        tenantId: row.tenantId,
        userId,
        role: row.role,
        linkedPersonId: row.personId,
        invitedBy: row.invitedBy,
      })
    } catch (err) {
      // The 0005 index fired: between loadUsableInvite's read and this insert,
      // a concurrent accept claimed the same person. The read guard is what
      // normally reports this; here it lost the race, so translate rather than
      // letting a raw duplicate-key error reach wrapAction and surface to the
      // invitee as an unexplained "Something went wrong".
      if (isLinkedPersonCollision(err)) throw new ActionError(LINKED_PERSON_TAKEN)
      throw err
    }
  } else if (already.linkedPersonId !== row.personId) {
    // Re-accepting an invite for the SAME person is the idempotent case and
    // falls through untouched. Anything else — a different person, or none at
    // all — means this account is already bound to another identity here, and
    // the insert above would be skipped: consuming the invite would report
    // success while linking nobody, and every later invite to this address
    // would then be refused as "already a member". Refuse BEFORE markConsumed
    // so a rejected accept does not burn the invite.
    //
    // _sendInvite refuses an address that already holds a membership in this
    // tenant, so the only route here is two PENDING invites for one address —
    // findPendingForEmail has no unique index behind it — with the first
    // already accepted. That is a state that should not occur, hence the log.
    console.error('[invites] accept refused: account already linked to a different person', {
      inviteId: row.id,
      invitePersonId: row.personId,
      membershipLinkedPersonId: already.linkedPersonId,
    })
    throw new ActionError(ALREADY_JOINED_AS_ANOTHER)
  }

  await inviteRepo.markConsumed(row.tenantId, row.id)
  const { token: sessionToken } = await createSession(userId)
  return { userId, sessionToken }
}

/** Accepts an OPEN invite — one carrying no address — on behalf of an
 *  ALREADY SIGNED-IN user.
 *
 *  This deliberately inverts acceptInvite's central rule. There, the invited
 *  address is the authority and the browser's session is ignored, because
 *  adopting it would let a signed-in user consume an invite addressed to
 *  someone else. Here there is no address, so the LINK is the entire
 *  authority and the session supplies the identity — which is only safe
 *  because the caller must already have proved that identity through Google
 *  or a magic link. That is why this takes a userId rather than reading a
 *  cookie itself: the proof happens upstream, in code that already exists,
 *  and this function cannot be tricked into skipping it.
 *
 *  The bearer property is real and is the point: whoever opens an open link
 *  and signs in becomes that person in the tree. D24 records it.
 *
 *  Separate function rather than a branch inside acceptInvite so that the
 *  email path's signature stays a bare token with no session to be tempted by
 *  — the property its header comment exists to protect. */
export async function acceptOpenInvite(
  token: string, userId: string,
): Promise<{ userId: string; slug: string }> {
  const { row } = await loadUsableInvite(token)

  // The mirror of acceptInvite's guard, and equally load-bearing: an ADDRESSED
  // invite accepted this way would bind to whoever happened to be signed in,
  // discarding the address the sender chose. That is the precise attack
  // acceptInvite's comment describes.
  if (row.email !== null) {
    throw new Error('acceptOpenInvite: addressed invite must be accepted via acceptInvite')
  }

  // loadUsableInvite already refused if someone else holds this person. Re-read
  // rather than trusting that: this caller signed in between the preview and
  // now, which is exactly the window in which another open link for the same
  // person could have been accepted.
  const linked = await inviteRepo.linkedMemberFor(row.tenantId, row.personId)
  if (linked && linked !== userId) throw new ActionError(LINKED_PERSON_TAKEN)

  const [already] = await db.select().from(membership).where(and(
    eq(membership.tenantId, row.tenantId), eq(membership.userId, userId)))

  if (!already) {
    try {
      await db.insert(membership).values({
        tenantId: row.tenantId,
        userId,
        role: row.role,
        linkedPersonId: row.personId,
        invitedBy: row.invitedBy,
      })
    } catch (err) {
      if (isLinkedPersonCollision(err)) throw new ActionError(LINKED_PERSON_TAKEN)
      throw err
    }
  } else if (already.linkedPersonId !== row.personId) {
    // Same refusal as acceptInvite, for the same reason — this account is
    // already somebody else in this tree, so consuming the invite would report
    // success while linking nobody.
    console.error('[invites] open accept refused: account already linked to a different person', {
      inviteId: row.id,
      invitePersonId: row.personId,
      membershipLinkedPersonId: already.linkedPersonId,
    })
    throw new ActionError(ALREADY_JOINED_AS_ANOTHER)
  }

  await inviteRepo.markConsumed(row.tenantId, row.id)

  // The caller (completeOpenAccept) redirects immediately after this returns,
  // and needs the slug to build a real /t/<slug>/tree link rather than
  // bouncing through the bare-route stub — the membership row just inserted
  // above IS the tenant to send them to, so look its slug up here rather than
  // making the caller re-derive it from membershipsFor and hope the ordering
  // picks the right one.
  const [tenantRow] = await db.select().from(tenant).where(eq(tenant.id, row.tenantId))
  if (!tenantRow) throw new Error(`acceptOpenInvite: tenant ${row.tenantId} not found after insert`)

  // No createSession: the caller already has one. Minting a second here would
  // leave a stray live session for an account that is already signed in.
  return { userId, slug: tenantRow.slug }
}

// ---------------------------------------------------------------------------
// Listing and revoking. First code in the app to branch on membership.role —
// the column has existed since phase 0 with nothing ever reading it.
// ---------------------------------------------------------------------------

/** One view for everyone: every member sees every invite in the tenant.
 *
 * This used to split by role — a member saw only what they sent. That split
 * never matched the rest of the feature: _sendInvite has no role check and
 * never had one, so a member could always mint a pending invite, and then not
 * see it beside anyone else's. The failure mode was concrete rather than
 * theoretical — two members inviting the same relative in turn each saw only
 * their own attempt, and the second was refused as already-invited with the
 * conflicting row invisible to the person who hit it.
 *
 * What this deliberately gives up: an invite row carries the invited EMAIL
 * ADDRESS, so every member now reads the address of everyone invited and not
 * yet joined. That is a wider audience than a contact_method row gets for the
 * same kind of data — mayReadContact gates those by visibility, and this list
 * gates by nothing but tenant. Accepted knowingly; the tenant scope below is
 * what remains load-bearing, and tests/invite-revoke.test.ts pins it for a
 * member and a curator both.
 *
 * Cancel and reissue are NOT widened to match. Seeing an invite and voiding
 * someone else's are different acts: _revokeInvite and _reissueInvite still
 * require sender-or-curator. */
export async function listInvitesFor(ctx: MemberCtx): Promise<ListedInvite[]> {
  return inviteRepo.listForTenant(ctx.tenantId)
}

export async function _revokeInvite(
  ctx: MemberCtx, input: { inviteId: string },
): Promise<{ inviteId: string }> {
  // Touches only invite and membership, neither RLS-protected, so no tenant
  // transaction is needed — the tenant-scoped repo signature plus the
  // explicit comparison below are the boundary.
  const row = await inviteRepo.get(ctx.tenantId, input.inviteId)
  // Same generic message for "no such invite" and "another tenant's invite" —
  // a distinct one would confirm that an id exists somewhere. get() is
  // already tenant-scoped so a cross-tenant id comes back undefined; this
  // comparison is a second guard in case that scoping ever changes.
  if (!row || row.tenantId !== ctx.tenantId) throw new ActionError(INVITE_GONE)

  const isSender = row.invitedBy === ctx.user.id
  if (!isSender && ctx.role !== 'CURATOR') {
    throw new ActionError('Only the person who sent an invite, or a curator, can cancel it.')
  }
  // Only PENDING is revocable. Revoking an ACCEPTED invite would imply
  // removing a member — out of scope for this phase and not a side effect a
  // misclick should trigger. REVOKED/EXPIRED are refused for the same reason:
  // a no-op state change here should still surface as an error, not silently
  // succeed.
  if (row.status !== 'PENDING') throw alreadyInState(row.status)

  // Soft state change only — revoked_at/revoked_by, never a DELETE. app_rw
  // has no DELETE grant.
  const revoked = await inviteRepo.markRevoked(ctx.tenantId, row.id, ctx.user.id)
  if (!revoked) {
    // The check above read the row a moment ago; markRevoked re-asserts
    // "still unconsumed and unrevoked" in its WHERE, so the database settles
    // it. Nothing updated means a concurrent accept or revoke won the race —
    // the same refusal as a non-PENDING invite, not a silent success. Re-read
    // so the message names the state that actually won rather than the stale
    // PENDING we started from.
    const fresh = await inviteRepo.get(ctx.tenantId, row.id)
    throw fresh ? alreadyInState(fresh.status) : new ActionError(INVITE_GONE)
  }
  return { inviteId: row.id }
}

export async function revokeInviteAction(
  slug: string, input: { inviteId: string },
): Promise<ActionResult<{ inviteId: string }>> {
  return wrapAction(async () => {
    const ctx = await requireMemberAction(slug)
    return _revokeInvite(ctx, input)
  })
}

/** Cancels a PENDING invite and issues a replacement, returning the new link.
 *
 * Exists because a link cannot be recovered, only replaced: inviteRepo.create
 * returns the plaintext token once and stores only its sha256, so a link shown
 * to a sender and then navigated away from is gone. Revoking first is what
 * makes offering this safe — the lost link dies at the moment the new one is
 * minted, rather than being left live alongside its replacement.
 */
export async function _reissueInvite(
  ctx: MemberCtx, tx: TenantTx, input: { inviteId: string },
): Promise<{ inviteId: string; link: string | null }> {
  const row = await inviteRepo.get(ctx.tenantId, input.inviteId)
  if (!row || row.tenantId !== ctx.tenantId) throw new ActionError(INVITE_GONE)

  // The same rule as _revokeInvite, for the same reason: this is a cancel and
  // a send stapled together, so it may not be reachable by anyone who could
  // not do each half on their own.
  const isSender = row.invitedBy === ctx.user.id
  if (!isSender && ctx.role !== 'CURATOR') {
    throw new ActionError('Only the person who sent an invite, or a curator, can replace its link.')
  }
  if (row.status !== 'PENDING') throw alreadyInState(row.status)

  const revoked = await inviteRepo.markRevoked(ctx.tenantId, row.id, ctx.user.id)
  if (!revoked) {
    // Lost a race with a concurrent accept or revoke — same handling as
    // _revokeInvite, re-read so the message names the state that won.
    const fresh = await inviteRepo.get(ctx.tenantId, row.id)
    throw fresh ? alreadyInState(fresh.status) : new ActionError(INVITE_GONE)
  }

  // Revoked BEFORE sending, necessarily: invite_live_email_unique permits one
  // live invite per (tenant, email), and _sendInvite refuses outright while a
  // pending one exists. The upside is that the replacement then runs every
  // send-time guard again — person still live, still unclaimed, sender still
  // under the hourly cap — because a reissue is a send and is held to a send's
  // rules.
  try {
    return await _sendInvite(ctx, tx, {
      personId: row.personId, email: row.email, deliver: 'link',
    })
  } catch (e) {
    // These two halves are not one transaction: inviteRepo writes on `db`, not
    // on this tenant tx, so the revoke above has already committed. Failing
    // here leaves the invite cancelled with no replacement. That is D21 in
    // docs/DEFERRALS-single-user.md — the same class of gap as D13, and not
    // fixed by catching it here — but a bare "that
    // person was removed" would leave the reader believing nothing changed,
    // when the row they were looking at has just become Cancelled.
    if (e instanceof ActionError) {
      throw new ActionError(
        `${e.message} The old link has been cancelled, so send a fresh invite from their page.`,
      )
    }
    throw e
  }
}

export async function reissueInviteAction(
  slug: string, input: { inviteId: string },
): Promise<ActionResult<{ inviteId: string; link: string | null }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _reissueInvite(ctx, tx, input)))
}
