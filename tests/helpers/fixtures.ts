/** Shared test fixtures for the takedown branch.
 *
 *  Introduced here rather than four local `seed()` helpers (the house
 *  convention — see tests/contact-reveal.test.ts, tests/undo.test.ts): this
 *  branch adds four test files that all need the same
 *  tenant+curator+person+membership shape, and a fixture that drifts between
 *  files is how a test comes to assert against a world no other test shares.
 *  Precedent: src/lib/fixtures/sullivan.ts, already imported by 20+ test
 *  files. This module lives under tests/helpers/ rather than src/lib/
 *  because it creates real `app_user` and `session` rows — shipped code must
 *  never do that.
 *
 *  Built from repos wherever a repo exists, not raw INSERTs. NOT because a
 *  raw insert would skip a revision — recordRevisions only diffs an explicit
 *  before/after pair, so the create-path repo methods used here
 *  (personRepo.create, contactRepo.add, storyRepo.create, unionRepo.create,
 *  nameRepo.add) never call it on a fresh insert either (stories.ts:53-55
 *  says this outright), and there is no DB trigger backing it. Revisions
 *  only appear once a later task calls update()/softDelete(), and that path
 *  reads current state via repo.get() — it does not care how the row was
 *  originally inserted. The real reasons: contactRepo.add runs encryption,
 *  hashing and assertNotBlank, and nameRepo.add runs the
 *  clearPreferredNames sibling-demotion invariant — a raw INSERT would skip
 *  both and produce a row a later repo call couldn't trust. Raw adminQuery
 *  INSERT is used only for `tenant` (an infrastructure write with no RLS,
 *  same as sullivan.ts), `app_user` (no repo exists, same as
 *  tests/undo.test.ts) and `membership` (no repo exists, same as
 *  tests/undo.test.ts and tests/union-form-action.test.ts).
 *
 *  `vi.mock` is deliberately NOT here — it is hoisted per test file and
 *  cannot be factored into a shared helper. A test file that drives a public
 *  `*Action(slug, …)` entry point declares its own `vi.mock('next/headers')`
 *  and `vi.mock('next/cache')`, copied from tests/union-form-action.test.ts.
 *  This module only supplies the data those tests need: a real session token
 *  (createSession) and a liveness check (sessionIsLive). */
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { tenant, appUser } from '@/lib/db/schema'
import {
  personRepo, nameRepo, unionRepo, contactRepo, storyRepo,
  type Actor, type ContactMethod,
} from '@/lib/db/repos'
import { inviteRepo } from '@/lib/invites/repo'
import { createSession as _createSession, getSessionUser } from '@/lib/auth/sessions'
import { type MemberCtx } from '@/lib/actions/context'
import { adminQuery } from './db'

// A bare `export { createSession }` re-export here silently compiles to an
// undefined binding — reproduced down to a minimal repro of just this file's
// leading doc comment plus the re-export, with vitest's oxc-based transform.
// NOT a Unicode/character-set trigger: swapping every em dash and ellipsis
// in that comment for plain ASCII of identical length still fails
// identically, and a 1-line comment of any content passes. It bisects on
// comment LENGTH — 20 ASCII lines pass, 24 fail — so this is a byte-offset
// miscount in the transform, not something about the characters used.
// Assigning through a const sidesteps it; behavior is identical.
export const createSession = _createSession

/** Is this session token still valid? Thin wrapper over getSessionUser,
 *  which already applies the not-revoked / not-expired predicate — no SQL
 *  duplicated here. */
export async function sessionIsLive(token: string): Promise<boolean> {
  return (await getSessionUser(token)) !== null
}

// ---- infrastructure writes: no RLS applies to these tables ----

async function createTenant(prefix: string): Promise<{ id: string; slug: string }> {
  const [t] = await db.insert(tenant).values({
    name: `${prefix} Family`, slug: `${prefix.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`,
  }).returning()
  return { id: t.id, slug: t.slug }
}

async function createAppUser(displayName: string): Promise<string> {
  const res = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
    [`${displayName.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@example.com`, displayName],
  )
  return res.rows[0].id as string
}

async function getAppUser(userId: string) {
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  return user
}

/** No membership repo exists (same as tests/undo.test.ts and
 *  tests/union-form-action.test.ts) — a raw INSERT on the app pool matches
 *  the house convention rather than inventing one here. */
export async function addMembership(
  tenantId: string, userId: string, role: 'CURATOR' | 'MEMBER', linkedPersonId: string | null = null,
): Promise<void> {
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, $3, $4)`,
    [tenantId, userId, role, linkedPersonId],
  )
}

// ---- domain writes: via repos, inside withTenant ----

export async function seedPerson(
  tenantId: string, actor: Actor, opts?: { given?: string; surname?: string },
): Promise<string> {
  return withTenant(tenantId, async (tx) => {
    const p = await personRepo.create(tx, { createdBy: actor, tenantId })
    if (opts?.given !== undefined || opts?.surname !== undefined) {
      await nameRepo.add(tx, {
        createdBy: actor, tenantId, personId: p.id, type: 'BIRTH',
        given: opts?.given, surname: opts?.surname, isPreferred: true,
      })
    }
    return p.id
  })
}

export async function seedContact(
  tenantId: string, personId: string, actor: Actor,
  visibility: ContactMethod['visibility'] = 'MEMBERS',
): Promise<string> {
  return withTenant(tenantId, async (tx) => {
    const c = await contactRepo.add(tx, {
      tenantId, personId, type: 'EMAIL',
      rawValue: `contact-${crypto.randomUUID().slice(0, 8)}@example.com`,
      visibility, addedBy: actor,
    })
    return c.id
  })
}

export async function seedUnion(
  tenantId: string, actor: Actor,
): Promise<{ unionId: string; partnerId: string; otherPartnerId: string }> {
  return withTenant(tenantId, async (tx) => {
    const a = await personRepo.create(tx, { createdBy: actor, tenantId })
    const b = await personRepo.create(tx, { createdBy: actor, tenantId })
    const u = await unionRepo.create(tx, {
      createdBy: actor, tenantId, partnerAId: a.id, partnerBId: b.id, type: 'MARRIAGE',
    })
    return { unionId: u.id, partnerId: a.id, otherPartnerId: b.id }
  })
}

export async function seedStory(tenantId: string, personId: string, actor: Actor): Promise<string> {
  return withTenant(tenantId, async (tx) => {
    const s = await storyRepo.create(tx, {
      tenantId, createdBy: actor, subjectType: 'PERSON', subjectId: personId,
      title: 'A story', bodyText: 'Once upon a time.',
    })
    return s.id
  })
}

/** `actorId` must be a real `app_user` id — invite.invited_by is NOT NULL
 *  with a foreign key to app_user (schema.ts), unlike the fixed-uuid `Actor`
 *  values (SEEDED_BY / TEST_ACTOR) most other seed helpers accept. */
export async function seedInvite(
  tenantId: string, personId: string, actorId: string,
  opts?: { deliver?: 'email' | 'open'; email?: string },
): Promise<{ id: string; token: string }> {
  const deliver = opts?.deliver ?? 'email'
  return inviteRepo.create({
    tenantId, personId, invitedBy: actorId,
    email: deliver === 'open' ? null : (opts?.email ?? `invitee-${crypto.randomUUID().slice(0, 8)}@example.com`),
  })
}

export async function seedLinkedMember(
  tenantId: string, actorId: string,
): Promise<{ personId: string; userId: string }> {
  const personId = await seedPerson(tenantId, actorId)
  const userId = await createAppUser('Linked Member')
  await addMembership(tenantId, userId, 'MEMBER', personId)
  return { personId, userId }
}

export async function seedLinkedCurator(
  tenantId: string, actorId: string,
): Promise<{ personId: string; userId: string }> {
  const personId = await seedPerson(tenantId, actorId)
  const userId = await createAppUser('Linked Curator')
  await addMembership(tenantId, userId, 'CURATOR', personId)
  return { personId, userId }
}

// ---- composite fixtures: a whole tenant, ready to act in ----

export type SeededCuratorTenant = {
  tenantId: string
  slug: string
  personId: string
  curatorId: string
  ctx: MemberCtx
}

export async function seedTenantWithCurator(): Promise<SeededCuratorTenant> {
  const { id: tenantId, slug } = await createTenant('Curator')
  const curatorId = await createAppUser('Curator')
  const personId = await seedPerson(tenantId, curatorId)
  await addMembership(tenantId, curatorId, 'CURATOR', personId)
  const user = await getAppUser(curatorId)
  const ctx: MemberCtx = { user, tenantId, role: 'CURATOR', linkedPersonId: personId }
  return { tenantId, slug, personId, curatorId, ctx }
}

export type SeededMemberTenant = SeededCuratorTenant & {
  memberId: string
  memberPersonId: string
  memberCtx: MemberCtx
}

export async function seedTenantWithMember(): Promise<SeededMemberTenant> {
  const base = await seedTenantWithCurator()
  const memberId = await createAppUser('Member')
  const memberPersonId = await seedPerson(base.tenantId, base.curatorId)
  await addMembership(base.tenantId, memberId, 'MEMBER', memberPersonId)
  const user = await getAppUser(memberId)
  const memberCtx: MemberCtx = { user, tenantId: base.tenantId, role: 'MEMBER', linkedPersonId: memberPersonId }
  return { ...base, memberId, memberPersonId, memberCtx }
}
