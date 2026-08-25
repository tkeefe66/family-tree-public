import { describe, it, expect, beforeEach, vi } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { eventRepo, unionRepo, personRepo, storyRepo } from '@/lib/db/repos'
import { getPersonBundle, getFamilyGraph } from '@/lib/db/queries/profile'
import { getUnionEditBundle } from '@/lib/db/queries/union'
import { inviteRepo } from '@/lib/invites/repo'
import { previewInvite } from '@/lib/actions/invites'
import { _takedownPerson } from '@/lib/actions/takedown'
import { _softDeletePerson } from '@/lib/actions/person'
import { createSession, SESSION_COOKIE } from '@/lib/auth/sessions'
import { resetDomainTables } from './helpers/db'
import {
  seedTenantWithCurator, seedUnion, seedPerson, seedInvite, seedStory,
} from './helpers/fixtures'

// Task 8b: the six leaks the spec's own §3.6 audit missed. Same discipline as
// tests/takedown-readpaths.test.ts (Task 8) — every test uses a MEMBER-shaped
// read wherever the leak is member-reachable, and every leak that carries an
// "ordinary soft delete leaves this alone" comment gets a counterpart proving
// it. loadPeopleWithDeath and loadUnionEvents are private to profile.ts, so
// they are exercised through the public bundle functions that call them.

// revalidatePath and next/headers's cookies() are no-ops outside a real
// request scope in Next 16 and throw under vitest unless mocked — same
// pattern as tests/union-form-action.test.ts, needed here only for the
// story-write-path tests (item 5), which drive the real, wrapAction-wrapped
// updateStoryAction/removeStoryAction rather than a private internal, because
// no such internal exists for them (unlike _takedownPerson, _softDeletePerson).
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
let sessionToken = ''
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === SESSION_COOKIE ? { name, value: sessionToken } : undefined),
  }),
}))

const { updateStoryAction, removeStoryAction } = await import('@/lib/actions/story')

beforeEach(resetDomainTables)

// ---------------------------------------------------------------------------
// Item 1: loadPeopleWithDeath — the surviving spouse reads "Widowed"
// ---------------------------------------------------------------------------

describe('a surviving spouse\'s marital status', () => {
  it('stops reading WIDOWED once the deceased partner is taken down', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId, otherPartnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: partnerId, type: 'DEATH', createdBy: ctx.user.id,
    }))

    // Sanity: WIDOWED before anything happens, so the assertion after
    // takedown is a real change and not a query that never worked.
    const before = await withTenant(tenantId, (tx) => getPersonBundle(tx, otherPartnerId))
    expect(before!.maritalStatus).toBe('WIDOWED')
    expect(before!.ownUnions.find((u) => u.union.id === unionId)).toBeDefined()

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: partnerId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const after = await withTenant(tenantId, (tx) => getPersonBundle(tx, otherPartnerId))
    // The union is still current and still a marriage — only the DEATH fact
    // is excluded, so status falls back to MARRIED, not UNKNOWN.
    expect(after!.maritalStatus).toBe('MARRIED')
  })

  it('an ORDINARY soft delete still leaves the surviving spouse WIDOWED', async () => {
    // The other direction. loadPeopleWithDeath's own comment says the DEATH
    // fact holds even once the person who died is soft-deleted — a blanket
    // liveness filter here would break that for the other 31 people in a
    // real tree, which is why this needs a takedown-aware exception.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { partnerId, otherPartnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: partnerId, type: 'DEATH', createdBy: ctx.user.id,
    }))

    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: partnerId }))

    const after = await withTenant(tenantId, (tx) => getPersonBundle(tx, otherPartnerId))
    expect(after!.maritalStatus).toBe('WIDOWED')
  })
})

// ---------------------------------------------------------------------------
// Item 2: loadUnionEvents — the wedding date and place, drawn on the tree
// ---------------------------------------------------------------------------

describe('the tree chart\'s marriage caption', () => {
  // A child link is required, not decoration: isEmptyUnion keeps a union
  // with no children only while at least two partners are visible.
  // Without one, taking a partner down would drop the union from the chart
  // entirely (already true before this task), and the marriage-caption
  // assertion below would pass for the wrong reason — the union being GONE,
  // not the caption being hidden on a union that still renders.
  async function unionWithChild(tenantId: string, actor: string) {
    const { unionId, partnerId, otherPartnerId } = await seedUnion(tenantId, actor)
    await withTenant(tenantId, async (tx) => {
      const child = await personRepo.create(tx, { tenantId, createdBy: actor })
      await unionRepo.addChild(tx, {
        tenantId, unionId, personId: child.id, createdBy: actor,
      })
      await eventRepo.create(tx, {
        tenantId, subjectType: 'UNION', subjectId: unionId, type: 'MARRIAGE',
        dateText: '1962', createdBy: actor,
      })
    })
    return { unionId, partnerId, otherPartnerId }
  }

  it('hides the marriage caption once one partner is taken down, keeping the union on the chart', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId, otherPartnerId } = await unionWithChild(tenantId, ctx.user.id)

    const before = await withTenant(tenantId, (tx) => getFamilyGraph(tx))
    const beforeUnion = before.unions.find((u) => u.unionId === unionId)
    expect(beforeUnion?.marriage?.dateText).toBe('1962')

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: partnerId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const after = await withTenant(tenantId, (tx) => getFamilyGraph(tx))
    const afterUnion = after.unions.find((u) => u.unionId === unionId)
    // Still on the chart (the child keeps it out of isEmptyUnion) — the
    // caption is gone, and so is the taken-down partner's slot, but the
    // surviving partner and the union itself remain.
    expect(afterUnion).toBeDefined()
    expect(afterUnion?.marriage).toBeNull()
    expect(afterUnion?.partnerAId === otherPartnerId || afterUnion?.partnerBId === otherPartnerId).toBe(true)
  })

  it('an ORDINARY soft delete still shows the marriage caption', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId } = await unionWithChild(tenantId, ctx.user.id)

    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: partnerId }))

    const after = await withTenant(tenantId, (tx) => getFamilyGraph(tx))
    const afterUnion = after.unions.find((u) => u.unionId === unionId)
    expect(afterUnion?.marriage?.dateText).toBe('1962')
  })
})

// ---------------------------------------------------------------------------
// Item 3: the invites row leaks the EMAIL, and live invites were never revoked
// ---------------------------------------------------------------------------

describe('the invites list under a live takedown', () => {
  it('blanks the invited email address, not just the "As" name', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    await seedInvite(tenantId, personId, ctx.user.id, { email: 'anna@example.com' })
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const invites = await inviteRepo.listForTenant(tenantId)
    expect(invites[0].personName).toBeNull()
    expect(invites[0].email).toBeNull()
  })

  it('an ORDINARY soft delete still shows the invited email address', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    await seedInvite(tenantId, personId, ctx.user.id, { email: 'anna@example.com' })
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    const invites = await inviteRepo.listForTenant(tenantId)
    expect(invites[0].email).toBe('anna@example.com')
  })
})

describe('the takedown cascade revokes live invites (spec §3.3)', () => {
  it('revokes a PENDING invite for the taken-down person, inside the same transaction', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    const { id: inviteId } = await seedInvite(tenantId, personId, ctx.user.id)

    const before = await inviteRepo.get(tenantId, inviteId)
    expect(before!.status).toBe('PENDING')

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const after = await inviteRepo.get(tenantId, inviteId)
    expect(after!.status).toBe('REVOKED')
    expect(after!.revokedBy).toBe(ctx.user.id)
  })

  it('an ORDINARY soft delete does NOT revoke the invite — only a takedown does', async () => {
    // The cascade's revocation is takedown-specific: _softDeletePerson is a
    // completely different action and never touches `invite`. This pins that
    // ordinary removal keeps its existing (unrelated) behaviour rather than
    // gaining a side effect this task did not intend.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    const { id: inviteId } = await seedInvite(tenantId, personId, ctx.user.id)

    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    const after = await inviteRepo.get(tenantId, inviteId)
    expect(after!.status).toBe('PENDING')
  })
})

// ---------------------------------------------------------------------------
// Item 4: the unauthenticated existence oracle (R13)
// ---------------------------------------------------------------------------

describe('previewInvite on a removed person\'s stale token', () => {
  it('says exactly what a dead token already says — byte-identical', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    const { token } = await seedInvite(tenantId, personId, ctx.user.id, { email: 'anna@example.com' })
    // Deliberately _softDeletePerson, NOT _takedownPerson: the cascade (item 3
    // above) now revokes this invite as part of takedown, and loadUsableInvite
    // checks invite.status !== 'PENDING' BEFORE it ever reaches the
    // person.deletedAt branch this test targets — a takedown here would make
    // this test pass for the wrong reason (the earlier, unrelated DEAD_TOKEN
    // branch) even with R13's fix reverted, which is exactly the kind of
    // vacuous test mutation-first-tests warns about. Q4's existence-oracle
    // rule is not takedown-specific anyway: an ordinary soft-deleted person's
    // invite must give a stranger the same non-answer.
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    const removedMessage = await previewInvite(token).then(
      () => { throw new Error('expected previewInvite to reject') },
      (e: Error) => e.message,
    )
    const deadTokenMessage = await previewInvite('this-token-never-existed').then(
      () => { throw new Error('expected previewInvite to reject') },
      (e: Error) => e.message,
    )

    // Byte-identical, not just similar wording — a distinct string here is
    // itself the unauthenticated existence oracle Q4 forbids: it would tell a
    // stranger holding a stale token that the person exists in some tree AND
    // that they left it, rather than just "this link doesn't work".
    expect(removedMessage).toBe(deadTokenMessage)
    expect(removedMessage).toMatch(/no longer valid/i)
  })
})

// ---------------------------------------------------------------------------
// Item 5: the story WRITE path (R14)
// ---------------------------------------------------------------------------

describe('editing or deleting a memory about a removed person', () => {
  async function seedAuthorSession(actor: string) {
    const { token } = await createSession(actor)
    sessionToken = token
  }

  it('refuses an edit once the subject is taken down, even by the memory\'s own author', async () => {
    const { tenantId, slug, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    const storyId = await seedStory(tenantId, personId, ctx.user.id)
    await seedAuthorSession(ctx.user.id)

    // Sanity: the edit works before the takedown, so refusal below is a real
    // change in behaviour and not a broken test harness.
    const okBefore = await updateStoryAction(slug, { storyId, bodyText: 'Before.' })
    expect(okBefore.ok).toBe(true)

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const editResult = await updateStoryAction(slug, { storyId, bodyText: 'After takedown.' })
    expect(editResult.ok).toBe(false)

    const deleteResult = await removeStoryAction(slug, { storyId })
    expect(deleteResult.ok).toBe(false)

    const row = await withTenant(tenantId, (tx) => storyRepo.get(tx, storyId))
    expect(row!.bodyText).toBe('Before.')
    expect(row!.deletedAt).toBeNull()
  })

  it('an ORDINARY soft delete refuses the edit too — this is a liveness gate, not a takedown-only one', async () => {
    // Matches the precedent Task 8 already set for the READ side
    // (storyRepo.listForPerson, see takedown-readpaths.test.ts): requireLivePerson
    // blocks on ANY removed person, deliberately, unlike items 1-3 above.
    const { tenantId, slug, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Bob' })
    const storyId = await seedStory(tenantId, personId, ctx.user.id)
    await seedAuthorSession(ctx.user.id)

    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    const editResult = await updateStoryAction(slug, { storyId, bodyText: 'After removal.' })
    expect(editResult.ok).toBe(false)
    const deleteResult = await removeStoryAction(slug, { storyId })
    expect(deleteResult.ok).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Item 6: the union page's form payload (R3)
// ---------------------------------------------------------------------------

describe('the union edit bundle under a live takedown', () => {
  it('hides the marriage and divorce facts once either partner is taken down', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'UNION', subjectId: unionId, type: 'MARRIAGE',
      dateText: '1962', createdBy: ctx.user.id,
    }))

    const before = await withTenant(tenantId, (tx) => getUnionEditBundle(tx, unionId))
    expect(before!.marriage?.dateText).toBe('1962')

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: partnerId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const after = await withTenant(tenantId, (tx) => getUnionEditBundle(tx, unionId))
    expect(after!.marriage).toBeNull()
    // The card is already hidden by Task 8's cardFor exception (pinned by
    // takedown-readpaths.test.ts); this test is about the marriage facts
    // specifically, which cardFor never touched.
    expect(after!.partnerA?.id).not.toBe(partnerId)
    expect(after!.partnerB?.id).not.toBe(partnerId)
  })

  it('an ORDINARY soft delete still shows the marriage and divorce facts', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      tenantId, subjectType: 'UNION', subjectId: unionId, type: 'MARRIAGE',
      dateText: '1962', createdBy: ctx.user.id,
    }))

    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: partnerId }))

    const after = await withTenant(tenantId, (tx) => getUnionEditBundle(tx, unionId))
    expect(after!.marriage?.dateText).toBe('1962')
  })

  // The raw-UUID-in-hidden-input half of this fix (union/[id]/page.tsx now
  // passes partnerA?.id/partnerB?.id, the already-filtered card ids, instead
  // of the raw union.partnerAId/union.partnerBId) has no test harness to
  // exercise directly — AGENTS.md: no component-test harness exists (vitest
  // only, no jsdom/Testing Library/Playwright). This test instead pins the
  // fact the fix depends on: the RAW union row still carries the taken-down
  // partner's id (query layer is deliberately unchanged there — `union` is
  // also used for type/isCurrent/etc — see this file's own comment on why
  // cardFor exists as a SEPARATE, filtered read of the same partner), while
  // the CARD the page now sources the form's id from is null. Verified by
  // code inspection that union/[id]/page.tsx:81-82 reads partnerA?.id, not
  // union.partnerAId.
  it('the raw union row still carries the id the filtered card no longer does', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: partnerId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const bundle = await withTenant(tenantId, (tx) => getUnionEditBundle(tx, unionId))
    const rawHasPartner = bundle!.union.partnerAId === partnerId || bundle!.union.partnerBId === partnerId
    const cardHasPartner = bundle!.partnerA?.id === partnerId || bundle!.partnerB?.id === partnerId
    expect(rawHasPartner).toBe(true)
    expect(cardHasPartner).toBe(false)
  })
})

