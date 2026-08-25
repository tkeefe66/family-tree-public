import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, storyRepo } from '@/lib/db/repos'
import { inviteRepo } from '@/lib/invites/repo'
import { getMemoriesForPerson, STORY_PROMPTS } from '@/lib/db/queries/memories'
import type { StoryViewer } from '@/lib/db/queries/story-permissions'
import { MASKED_DISPLAY_NAME } from '@/lib/domain/masked-name'
import { _takedownPerson } from '@/lib/actions/takedown'
import { tenantMembers } from '@/lib/auth/current'
import { adminQuery, resetDomainTables } from './helpers/db'
import {
  seedTenantWithCurator, seedTenantWithMember, seedPerson, seedInvite,
  type SeededCuratorTenant, type SeededMemberTenant,
} from './helpers/fixtures'

// FINAL REVIEW, item 2. Task 8c ruled that app_user.display_name is
// identifying information to be masked under a live takedown, and applied it
// to the member list (tenantMembers). Two other surfaces render the same
// string to every member and never consulted takedown state:
//
//   - the invite list's "Invited by" column — every member sees every invite
//     (D23), so invites the taken-down person sent still read out their name;
//   - a memory's byline — storyRepo.listForPerson gates on the story's
//     SUBJECT, so a story the taken-down person wrote ABOUT SOMEONE ELSE is
//     not filtered by it at all and their name showed on that relative's page.
//
// Both now mask with the same constant on the same condition. Each has an
// ordinary-removal counterpart below, because a guard that keyed on
// person.deleted_at instead of on the takedown row would pass every masking
// assertion here and be a different, wider rule.
//
// SELF-TAKEDOWN is what these drive, and deliberately: the cascade DELETES a
// non-self target's membership row (takedown.ts), which takes
// membership.linked_person_id — the only link there is between an account and
// a person — with it. See the fix report; masking cannot key on a row the
// cascade removed.

let t: SeededCuratorTenant

beforeEach(async () => {
  await resetDomainTables()
  t = await seedTenantWithCurator()
})

/** The curator asks for their own record off the tree. Task 5's
 *  "skipped-self" branch: the membership survives, because they asked for
 *  their PERSON record to go, not their access. */
const selfTakedown = () => withTenant(t.tenantId, (tx) => _takedownPerson(t.ctx, tx, {
  personId: t.personId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
}))

const ordinaryRemoval = () => withTenant(t.tenantId, (tx) => personRepo.softDelete(
  tx, t.personId, t.curatorId,
))

describe('the "Invited by" column', () => {
  async function inviterNameOnTheOneInvite(): Promise<string | null> {
    const rows = await inviteRepo.listForTenant(t.tenantId)
    expect(rows).toHaveLength(1)
    return rows[0].inviterName
  }

  it('masks the account name of an inviter under a live takedown', async () => {
    const invitee = await seedPerson(t.tenantId, t.curatorId)
    await seedInvite(t.tenantId, invitee, t.curatorId)
    expect(await inviterNameOnTheOneInvite()).toBe('Curator')

    await selfTakedown()

    expect(await inviterNameOnTheOneInvite()).toBe(MASKED_DISPLAY_NAME)
  })

  it('leaves the name alone when the inviter is only ORDINARILY removed', async () => {
    const invitee = await seedPerson(t.tenantId, t.curatorId)
    await seedInvite(t.tenantId, invitee, t.curatorId)

    await ordinaryRemoval()

    expect(await inviterNameOnTheOneInvite()).toBe('Curator')
  })
})

describe("a memory's byline on someone else's page", () => {
  const viewer: StoryViewer = { userId: 'unused-in-this-assertion', role: 'MEMBER' }

  /** A story the curator wrote ABOUT a different, live relative. This is the
   *  shape listForPerson's liveness gate does not touch: the subject is live,
   *  so the story renders — the only thing identifying the taken-down person
   *  is the byline. */
  async function storyAboutSomeoneElse(): Promise<string> {
    const subject = await seedPerson(t.tenantId, t.curatorId, { given: 'Live', surname: 'Relative' })
    await withTenant(t.tenantId, (tx) => storyRepo.create(tx, {
      tenantId: t.tenantId, createdBy: t.curatorId, authorUserId: t.curatorId,
      subjectType: 'PERSON', subjectId: subject, prompt: 'STORY',
      title: 'A story', bodyText: 'Once upon a time.',
    }))
    return subject
  }

  const bylineOn = (subject: string) => withTenant(t.tenantId, async (tx) => {
    const groups = await getMemoriesForPerson(tx, subject, STORY_PROMPTS, viewer)
    const entries = groups.flatMap((g) => g.entries)
    expect(entries).toHaveLength(1)
    return entries[0].authorName
  })

  it('masks the author name under a live takedown, and still renders the story', async () => {
    const subject = await storyAboutSomeoneElse()
    expect(await bylineOn(subject)).toBe('Curator')

    await selfTakedown()

    // The story itself stays — it is the live relative's memory. Only the name
    // attached to it goes.
    expect(await bylineOn(subject)).toBe(MASKED_DISPLAY_NAME)
  })

  it('leaves the byline alone when the author is only ORDINARILY removed', async () => {
    const subject = await storyAboutSomeoneElse()

    await ordinaryRemoval()

    expect(await bylineOn(subject)).toBe('Curator')
  })
})

// ── OWNER FIX, 2026-08-18 ────────────────────────────────────────────────────
// Everything above drives a SELF-takedown, because when it was written that
// was the only takedown the masking could see: it keyed on
// membership.linked_person_id, and the cascade DELETES a non-self target's
// membership row (actions/takedown.ts) — the only link the schema has between
// an account and a person. So the guard was destroyed by the very operation it
// guarded, and a taken-down MEMBER's name went on reading out to every member.
//
// The takedown row now records the account itself (takedown.subject_user_id,
// written by the cascade BEFORE the membership delete and in the same
// transaction), and all three masking sites key on that. These are the tests
// for the case that could not work before: a MEMBER, taken down by the
// CURATOR, membership row gone.
describe('a taken-down MEMBER whose membership the cascade deleted', () => {
  let m: SeededMemberTenant

  beforeEach(async () => {
    await resetDomainTables()
    m = await seedTenantWithMember()
  })

  /** The curator honours the member's request. Task 5's non-self branch:
   *  the membership row is DELETED, taking linked_person_id with it. */
  const takeDownTheMember = () => withTenant(m.tenantId, (tx) => _takedownPerson(m.ctx, tx, {
    personId: m.memberPersonId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
  }))

  const memberRemovedOrdinarily = () => withTenant(m.tenantId, (tx) => personRepo.softDelete(
    tx, m.memberPersonId, m.curatorId,
  ))

  it('is the case the old membership-keyed guard could not see: the row is gone', async () => {
    const result = await takeDownTheMember()
    // Not an incidental detail — it is the whole reason this column exists.
    expect(result.membership).toBe('removed')
    const { rows } = await adminQuery(
      `SELECT 1 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [m.tenantId, m.memberId],
    )
    expect(rows).toHaveLength(0)
    // …and the fact the masking needs survived it, on the takedown row.
    const { rows: td } = await adminQuery(
      `SELECT subject_user_id FROM takedown WHERE person_id = $1`, [m.memberPersonId],
    )
    expect(td).toHaveLength(1)
    expect(td[0].subject_user_id).toBe(m.memberId)
  })

  describe('the "Invited by" column', () => {
    /** An invite the MEMBER sent. The cascade revokes invites FOR the
     *  taken-down person, never invites they SENT, so this row stays on
     *  /t/[slug]/invites — read by every member (D23) — with their account
     *  name in it. */
    async function inviteSentByTheMember(): Promise<void> {
      const invitee = await seedPerson(m.tenantId, m.curatorId)
      await seedInvite(m.tenantId, invitee, m.memberId)
    }

    const inviterName = async () => {
      const rows = await inviteRepo.listForTenant(m.tenantId)
      const row = rows.find((r) => r.invitedBy === m.memberId)
      expect(row).toBeDefined()
      return row!.inviterName
    }

    it('masks the account name of a taken-down MEMBER who sent an invite', async () => {
      await inviteSentByTheMember()
      expect(await inviterName()).toBe('Member')

      await takeDownTheMember()

      expect(await inviterName()).toBe(MASKED_DISPLAY_NAME)
    })

    it('leaves the name alone when that member is only ORDINARILY removed', async () => {
      await inviteSentByTheMember()

      await memberRemovedOrdinarily()

      expect(await inviterName()).toBe('Member')
    })
  })

  describe("a memory's byline on someone else's page", () => {
    const viewer: StoryViewer = { userId: 'unused-in-this-assertion', role: 'MEMBER' }

    /** A story the MEMBER wrote about a different, live relative — the shape
     *  listForPerson's liveness gate does not touch. */
    async function storyByTheMember(): Promise<string> {
      const subject = await seedPerson(m.tenantId, m.curatorId, { given: 'Live', surname: 'Cousin' })
      await withTenant(m.tenantId, (tx) => storyRepo.create(tx, {
        tenantId: m.tenantId, createdBy: m.memberId, authorUserId: m.memberId,
        subjectType: 'PERSON', subjectId: subject, prompt: 'STORY',
        title: 'A story', bodyText: 'Once upon a time.',
      }))
      return subject
    }

    const bylineOn = (subject: string) => withTenant(m.tenantId, async (tx) => {
      const groups = await getMemoriesForPerson(tx, subject, STORY_PROMPTS, viewer)
      const entries = groups.flatMap((g) => g.entries)
      expect(entries).toHaveLength(1)
      return entries[0].authorName
    })

    it('masks the byline of a taken-down MEMBER, and still renders the story', async () => {
      const subject = await storyByTheMember()
      expect(await bylineOn(subject)).toBe('Member')

      await takeDownTheMember()

      expect(await bylineOn(subject)).toBe(MASKED_DISPLAY_NAME)
    })

    it('leaves the byline alone when that member is only ORDINARILY removed', async () => {
      const subject = await storyByTheMember()

      await memberRemovedOrdinarily()

      expect(await bylineOn(subject)).toBe('Member')
    })
  })

  describe('the member list', () => {
    // The third surface, and the one where the two keyings AGREE today — said
    // out loud rather than left for the next reader to rediscover. A membership
    // the cascade deleted is not in this list at all: there is no row to mask.
    // tenantMembers is still keyed on subject_user_id, and tests/current.test.ts
    // carries the assertion that proves it (masking survives a membership whose
    // linked_person_id is gone).
    it('drops the taken-down member from the list entirely — nothing left to mask', async () => {
      expect((await tenantMembers(m.tenantId)).map((x) => x.displayName)).toContain('Member')

      await takeDownTheMember()

      const names = (await tenantMembers(m.tenantId)).map((x) => x.displayName)
      expect(names).not.toContain('Member')
      expect(names).not.toContain(MASKED_DISPLAY_NAME)
    })
  })
})
