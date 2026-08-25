import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, contactRepo } from '@/lib/db/repos'
import {
  mayReadContact, mayWriteContactsOn, type ContactViewer,
} from '@/lib/db/queries/contact-permissions'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 't') RETURNING id`)
  tenantId = res.rows[0].id
})

const OWNER_USER = '11111111-1111-1111-1111-111111111111'
const OTHER_USER = '22222222-2222-2222-2222-222222222222'

describe('mayReadContact', () => {
  const row = (visibility: 'MEMBERS' | 'CURATORS' | 'SELF', personId: string) =>
    ({ visibility, personId } as Pick<Awaited<ReturnType<typeof contactRepo.add>>, 'visibility' | 'personId'>)

  const curator: ContactViewer = { userId: OTHER_USER, role: 'CURATOR', personId: 'p-curator' }
  const member: ContactViewer = { userId: OTHER_USER, role: 'MEMBER', personId: 'p-member' }
  const owner: ContactViewer = { userId: OWNER_USER, role: 'MEMBER', personId: 'p-subject' }
  const unlinked: ContactViewer = { userId: OTHER_USER, role: 'MEMBER', personId: null }

  it('MEMBERS is readable by everyone', () => {
    for (const v of [curator, member, owner, unlinked]) {
      expect(mayReadContact(row('MEMBERS', 'p-subject'), v)).toBe(true)
    }
  })

  it('CURATORS is readable by curators and by the owner, not by other members', () => {
    expect(mayReadContact(row('CURATORS', 'p-subject'), curator)).toBe(true)
    expect(mayReadContact(row('CURATORS', 'p-subject'), owner)).toBe(true)
    expect(mayReadContact(row('CURATORS', 'p-subject'), member)).toBe(false)
    expect(mayReadContact(row('CURATORS', 'p-subject'), unlinked)).toBe(false)
  })

  // The deliberate asymmetry from the spec, asserted rather than commented:
  // three levels where the top one reads everything is two levels.
  it('SELF is readable ONLY by the owner — not even by a curator', () => {
    expect(mayReadContact(row('SELF', 'p-subject'), owner)).toBe(true)
    expect(mayReadContact(row('SELF', 'p-subject'), curator)).toBe(false)
    expect(mayReadContact(row('SELF', 'p-subject'), member)).toBe(false)
    expect(mayReadContact(row('SELF', 'p-subject'), unlinked)).toBe(false)
  })

  it('an unlinked member never matches by owner, even against a null person id', () => {
    expect(mayReadContact(row('SELF', null as unknown as string), unlinked)).toBe(false)
  })
})

describe('mayWriteContactsOn', () => {
  it('a curator may write on anyone', () => {
    expect(mayWriteContactsOn('p-subject', { userId: OTHER_USER, role: 'CURATOR', personId: 'p-c' })).toBe(true)
  })
  it('a member may write only on their own person', () => {
    expect(mayWriteContactsOn('p-subject', { userId: OWNER_USER, role: 'MEMBER', personId: 'p-subject' })).toBe(true)
    expect(mayWriteContactsOn('p-subject', { userId: OTHER_USER, role: 'MEMBER', personId: 'p-other' })).toBe(false)
  })
  it('an unlinked member may write on nobody', () => {
    expect(mayWriteContactsOn('p-subject', { userId: OTHER_USER, role: 'MEMBER', personId: null })).toBe(false)
  })
})

describe('listForPerson filters in SQL', () => {
  it('returns exactly what the viewer may read, per visibility', async () => {
    const { asOwner, asCurator, asMember } = await withTenant(tenantId, async (tx) => {
      const subject = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const other = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      for (const [visibility, rawValue] of [
        ['MEMBERS', 'members@example.com'],
        ['CURATORS', 'curators@example.com'],
        ['SELF', 'self@example.com'],
      ] as const) {
        await contactRepo.add(tx, {
          addedBy: TEST_ACTOR,
          tenantId, personId: subject.id, type: 'EMAIL', rawValue, visibility,
        })
      }
      const owner: ContactViewer = { userId: OWNER_USER, role: 'MEMBER', personId: subject.id }
      const curator: ContactViewer = { userId: OTHER_USER, role: 'CURATOR', personId: other.id }
      const member: ContactViewer = { userId: OTHER_USER, role: 'MEMBER', personId: other.id }
      return {
        asOwner: await contactRepo.listForPerson(tx, subject.id, owner),
        asCurator: await contactRepo.listForPerson(tx, subject.id, curator),
        asMember: await contactRepo.listForPerson(tx, subject.id, member),
      }
    })
    expect(asOwner.map((r) => r.visibility).sort()).toEqual(['CURATORS', 'MEMBERS', 'SELF'])
    expect(asCurator.map((r) => r.visibility).sort()).toEqual(['CURATORS', 'MEMBERS'])
    expect(asMember.map((r) => r.visibility)).toEqual(['MEMBERS'])
  })

  it('agrees with mayReadContact row for row', async () => {
    const { rows, viewer, visible } = await withTenant(tenantId, async (tx) => {
      const subject = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const other = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      for (const [visibility, rawValue] of [
        ['MEMBERS', 'a@example.com'], ['CURATORS', 'b@example.com'], ['SELF', 'c@example.com'],
      ] as const) {
        await contactRepo.add(tx, { addedBy: TEST_ACTOR, tenantId, personId: subject.id, type: 'EMAIL', rawValue, visibility })
      }
      const viewer: ContactViewer = { userId: OTHER_USER, role: 'CURATOR', personId: other.id }
      const all = await contactRepo._listForPersonUnfiltered(tx, subject.id)
      return { rows: all, viewer, visible: await contactRepo.listForPerson(tx, subject.id, viewer) }
    })
    // The SQL predicate and the TS predicate must never disagree — that drift
    // would show as a control that appears and then refuses.
    expect(visible.map((r) => r.id).sort())
      .toEqual(rows.filter((r) => mayReadContact(r, viewer)).map((r) => r.id).sort())
  })

  it('a suppressed row is invisible to everyone including the owner', async () => {
    const seen = await withTenant(tenantId, async (tx) => {
      const subject = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const c = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: subject.id, type: 'EMAIL', rawValue: 'gone@example.com',
      })
      await contactRepo.suppress(tx, c.id, OWNER_USER)
      return contactRepo.listForPerson(tx, subject.id,
        { userId: OWNER_USER, role: 'CURATOR', personId: subject.id })
    })
    expect(seen).toHaveLength(0)
  })
})
