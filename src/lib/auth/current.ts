import { cookies } from 'next/headers'
import { redirect, notFound } from 'next/navigation'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { withTenant } from '@/lib/db/tenant'
import { takedownRepo } from '@/lib/db/repos'
import { appUser, membership, person, tenant } from '@/lib/db/schema'
import { buildCards, type PersonCard } from '@/lib/db/queries/profile'
import { getSessionUser, SESSION_COOKIE, type AppUser } from '@/lib/auth/sessions'
import { hashPassword, verifyPassword } from '@/lib/auth/tokens'
import { assertRateLimit } from '@/lib/rate-limit'
import { MASKED_DISPLAY_NAME } from '@/lib/domain/masked-name'

export async function getCurrentUser(): Promise<AppUser | null> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  if (!token) return null
  const result = await getSessionUser(token)
  return result?.user ?? null
}

/** Server-component gate: redirects to /login rather than returning null. */
export async function requireUser(): Promise<AppUser> {
  const user = await getCurrentUser()
  if (!user) redirect('/login')
  return user
}

/** Server-component/route gate for the admin panel. notFound(), not a 403 —
 *  a non-admin gets exactly the response they'd get for a route that
 *  doesn't exist, so the panel's existence isn't disclosed by status code. */
export async function requirePlatformAdmin(): Promise<AppUser> {
  const user = await requireUser()
  if (!user.platformAdmin) notFound()
  return user
}

export type Membership = {
  tenantId: string
  tenantName: string
  slug: string
  role: 'CURATOR' | 'MEMBER'
  linkedPersonId: string | null
}

// membership/tenant are infra tables (no RLS, no tenant_id column on
// themselves) — queried directly on the app pool, not via withTenant().
// Ordered by joined_at so a user with multiple memberships gets a
// deterministic "first" membership across separate queries in the same
// render (layout header vs. member table), rather than whatever order
// Postgres happens to return.
//
// Excludes SUSPENDED tenants on purpose: a member of a suspended tenant is
// meant to get exactly the access a non-member has (spec), and this is the
// function every chooser/switcher UI reads to decide which tenants a user
// can act on. This makes the function's semantics "what should this user
// see", not "every membership row that exists" — admin's userDetail needs
// the latter (an operator investigating a suspended tenant must still see
// who's in it) and deliberately does NOT call this function; see its own
// query in src/lib/admin/fleet.ts.
export async function membershipsFor(userId: string): Promise<Membership[]> {
  return db
    .select({
      tenantId: membership.tenantId,
      tenantName: tenant.name,
      slug: tenant.slug,
      role: membership.role,
      linkedPersonId: membership.linkedPersonId,
    })
    .from(membership)
    .innerJoin(tenant, eq(membership.tenantId, tenant.id))
    .where(and(eq(membership.userId, userId), eq(tenant.status, 'ACTIVE')))
    .orderBy(asc(membership.joinedAt))
}

/** The user's membership in ONE named tree, or null.
 *
 *  This replaces soleMembership, deleted in this same change (plan Task 10):
 *  the /t/<slug> move made every caller name the tree it acts on, so nothing
 *  was left calling the old "which tree is this user in?" lookup — a question
 *  with no correct answer once anyone holds two, which is why it had to raise.
 *  This answers "is this user in THAT tree?", which always has one, because
 *  membership_pk is unique on (tenant_id, user_id) and tenant.slug is unique.
 *
 *  Null, never a fallback to another tree: a user who mistypes a slug or follows
 *  a link to a tree they have left gets a 404 from the caller. Silently rehoming
 *  them is the exact bug the URL move exists to delete. */
export async function activeMembership(userId: string, slug: string): Promise<Membership | null> {
  const rows = await db
    .select({
      tenantId: membership.tenantId,
      tenantName: tenant.name,
      slug: tenant.slug,
      role: membership.role,
      linkedPersonId: membership.linkedPersonId,
      status: tenant.status,
    })
    .from(membership)
    .innerJoin(tenant, eq(membership.tenantId, tenant.id))
    .where(and(eq(membership.userId, userId), eq(tenant.slug, slug)))
  const row = rows[0]
  if (!row || row.status === 'SUSPENDED') return null
  const { status, ...rest } = row
  return rest
}

/** Whether TENANT may mint an addressless (open) invite link — D24 in
 *  docs/DEFERRALS-single-user.md. False for every tenant created after
 *  2026-08-23; true only for tenants backfilled by that migration. tenant is
 *  a no-RLS infra table, queried directly like membership/tenant above. */
export async function tenantAllowsOpenInvites(tenantId: string): Promise<boolean> {
  const [row] = await db
    .select({ legacyOpenInvites: tenant.legacyOpenInvites })
    .from(tenant)
    .where(eq(tenant.id, tenantId))
  return row?.legacyOpenInvites ?? false
}

export type TenantMember = {
  userId: string
  displayName: string
  role: 'CURATOR' | 'MEMBER'
  joinedAt: Date
  linkedPersonId: string | null
}

// A self-takedown curator keeps their membership on purpose (Task 5's
// "skipped-self" branch: they asked for their PERSON record off the tree,
// not for their access to be revoked), but nothing before Task 8c masked
// their name here — so it stayed listed, unmarked, to every MEMBER forever.
// Owner decision, 2026-08-18 (Task 8c, item 2): mask the displayed name,
// leave the row (role, joined date, admin controls) untouched — the account
// still holds real access a curator must be able to manage. Deliberately
// NOT "removed"/"taken down" or any word that would explain the absence:
// that would leak the same fact Q3 ("nothing in the tree, no tombstone")
// exists to keep hidden, just through a different column. 'Unnamed member'
// matches the house idiom for "no name to show" (displayNameFor's 'Unnamed
// person', info-rows.ts's 'Unnamed') rather than inventing new wording.
//
// FINAL REVIEW: the constant itself moved to domain/masked-name.ts when two
// more surfaces turned out to render the same string unmasked (the invite
// list's "Invited by" column and a memory's byline). Both live in the db
// layer and cannot import this module — it pulls in next/headers.

// membership/app_user are infra tables (no RLS) — queried directly on the
// app pool, not via withTenant(). This is the only sanctioned way for app
// code to read the tenant member list; do not import `db` in src/app/ —
// see tests/import-boundary.test.ts.
//
// The mask keys on the USER id, through takedownRepo.liveForUsers (the single
// sanctioned reader of the takedown table), and NOT on
// membership.linked_person_id. That was the original condition and it was
// structurally wrong: the cascade DELETES a non-self target's membership row
// (actions/takedown.ts), taking with it the only link the schema has between
// an account and a person, so the guard could only ever fire for a
// self-takedown. takedown.subject_user_id is the cascade's own record of that
// account and survives it — the takedown row is the authority (spec C3).
//
// On this surface the two conditions happen to agree today, because a
// membership the cascade deleted no longer appears in this list at all: the
// row is gone rather than masked. It is still keyed the new way, because a
// masking rule that is right for the wrong reason on one of three surfaces is
// how the three drift apart.
//
// The takedown lookup runs inside withTenant because takedownRepo requires a
// tenant-scoped tx; the member list itself stays on the bare `db` client, same
// as before.
export async function tenantMembers(tenantId: string): Promise<TenantMember[]> {
  const rows = await db
    .select({
      userId: membership.userId,
      displayName: appUser.displayName,
      role: membership.role,
      joinedAt: membership.joinedAt,
      linkedPersonId: membership.linkedPersonId,
    })
    .from(membership)
    .innerJoin(appUser, eq(membership.userId, appUser.id))
    .where(eq(membership.tenantId, tenantId))
    .orderBy(asc(membership.joinedAt))

  const takenDown = await withTenant(
    tenantId, (tx) => takedownRepo.liveForUsers(tx, rows.map((r) => r.userId)),
  )

  return rows.map((r) => {
    const masked = takenDown.has(r.userId)
    return {
      userId: r.userId,
      displayName: masked ? MASKED_DISPLAY_NAME : r.displayName,
      role: r.role,
      joinedAt: r.joinedAt,
      // Same treatment as displayName, and for the same reason: linked_person_id
      // is the only link the schema has from an account to a person record
      // (invites.ts, schema.ts's own comment). The soft-deleted person behind a
      // takedown already drops out of linkedPersonCards' card query below, but
      // that is that CALLER's business logic, not a boundary this function
      // should lean on — a future reader of the raw id (a details link, an
      // export) would reconstruct the exact link the mask exists to hide. Null
      // it here, at the one place that already knows who is masked, rather than
      // trust every downstream reader to re-derive the same rule.
      linkedPersonId: masked ? null : r.linkedPersonId,
    }
  })
}

/** Every linked person's card, in one query — not one per member row. Mirrors
 *  loadCardMap in src/lib/db/queries/profile.ts (that helper is private to the
 *  query layer; this caller only needs the plain PersonCard, not the rest of
 *  the profile-bundle machinery it's built for). Soft-deleted people drop out
 *  of the result silently, same as loadCardMap — which includes every person
 *  behind a live takedown, since a takedown soft-deletes its person as part of
 *  the same cascade. The caller treats a miss as "not linked", same as null. */
export async function linkedPersonCards(
  tenantId: string, personIds: (string | null)[],
): Promise<Map<string, PersonCard>> {
  const ids = [...new Set(personIds.filter((id): id is string => id !== null))]
  if (ids.length === 0) return new Map()
  return withTenant(tenantId, async (tx) => {
    const peopleRows = await tx.select().from(person)
      .where(and(inArray(person.id, ids), isNull(person.deletedAt)))
    const cards = await buildCards(tx, peopleRows)
    return new Map(cards.map((c) => [c.id, c]))
  })
}

export class ValidationError extends Error {}

const MIN_PASSWORD_LENGTH = 10

/** Sets or replaces a password.
 *
 *  `currentPassword` is required to REPLACE one and meaningless when setting the
 *  first — the first set is reached from a magic-link or Google session that has
 *  already proved control of the address, and there is nothing to prove against.
 *
 *  The proof lives here rather than in the route so there is no unproofed path
 *  left exported. Without it a session is enough to mint permanent independent
 *  credentials: anyone who borrows a signed-in browser for a minute sets their
 *  own password and keeps access long after the session is gone, with the owner
 *  never told and never signed out. */
export async function setPassword(
  userId: string, password: string, currentPassword?: string,
): Promise<void> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  }

  const [existing] = await db
    .select({ passwordHash: appUser.passwordHash })
    .from(appUser)
    .where(eq(appUser.id, userId))

  if (existing?.passwordHash) {
    // One message for "you sent nothing" and "you sent the wrong thing": the
    // caller is already authenticated, so there is no enumeration to protect
    // against, but two messages would be two things to keep in step.
    if (!currentPassword || !verifyPassword(currentPassword, existing.passwordHash)) {
      throw new ValidationError('Your current password is incorrect.')
    }
  }

  const hash = hashPassword(password)
  await db.update(appUser).set({ passwordHash: hash }).where(eq(appUser.id, userId))
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

// Password is never the front door (magic link / Google are) — but when it
// IS used, an unknown email must be indistinguishable from a wrong password,
// both in response shape and in response time. Without this, an attacker
// timing responses could enumerate registered emails by noticing that
// "unknown email" returns faster than "known email, wrong password" (the
// latter pays for a real scrypt hash; the former would otherwise pay
// nothing). Precomputing a dummy hash once at module load and verifying
// against it on every "no such user / no password set" path keeps the two
// cases doing comparable work.
const DUMMY_PASSWORD_HASH = hashPassword('dummy-fixed-password-for-timing-parity')

export async function passwordLogin(
  email: string,
  password: string,
  ip?: string,
): Promise<{ userId: string } | null> {
  const normalized = normalizeEmail(email)
  await assertRateLimit(`pw:${normalized}`, 5, 900)
  if (ip) await assertRateLimit(`pw:ip:${ip}`, 20, 900)

  const [user] = await db.select().from(appUser).where(eq(appUser.email, normalized))

  if (!user || !user.passwordHash) {
    verifyPassword(password, DUMMY_PASSWORD_HASH)
    return null
  }

  if (!verifyPassword(password, user.passwordHash)) return null
  return { userId: user.id }
}
