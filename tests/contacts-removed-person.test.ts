import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, contactRepo } from '@/lib/db/repos'
import { ContactAccessDenied } from '@/lib/db/repos/contacts'
import { getContactsForPerson } from '@/lib/db/queries/contacts'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

// Removing a person did NOT hide their contacts. `listForPerson` filtered
// suppressed_at and visibility but never person liveness, and the details page
// reaches it through getPersonBundleForDetails, which skips the deleted_at gate
// on purpose so the "Removed — Undo?" banner can render. So a removed person's
// contacts came back rendered, masked, with a working Reveal button, to any
// member holding a stale link — and D5 makes contact ids enumerable.
//
// Every test here uses a VIEWER WHO IS ALLOWED TO READ THE ROW. A fixture whose
// viewer was already refused by mayReadContact would pass against the unfixed
// code and prove nothing.

let tenantId: string
let personId: string
let contactId: string

const VIEWER = { userId: 'cccc0000-0000-4000-8000-000000000001', role: 'CURATOR' as const, personId: null }

beforeEach(async () => {
  await resetDomainTables()
  const t = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 't') RETURNING id`)
  tenantId = t.rows[0].id
  const ids = await withTenant(tenantId, async (tx) => {
    const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
    const c = await contactRepo.add(tx, {
      addedBy: TEST_ACTOR, tenantId, personId: p.id,
      type: 'PHONE_MOBILE', rawValue: '+15551230000', visibility: 'MEMBERS',
    })
    return { personId: p.id, contactId: c.id }
  })
  personId = ids.personId
  contactId = ids.contactId
})

describe('a removed person has no readable contacts', () => {
  // Control. Without this the two tests below pass vacuously if the fixture is
  // wrong — an empty list proves nothing when it was always empty.
  it('while the person is live, the contact IS listed and IS revealable', async () => {
    const { rows, value } = await withTenant(tenantId, async (tx) => ({
      rows: await contactRepo.listForPerson(tx, personId, VIEWER),
      value: await contactRepo.reveal(tx, contactId, VIEWER),
    }))
    expect(rows).toHaveLength(1)
    expect(value).toBe('+15551230000')
  })

  // Mutation this catches: the personIsLive guard removed from listForPerson.
  it('listForPerson returns nothing once the person is removed', async () => {
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, personId, TEST_ACTOR))
    const rows = await withTenant(tenantId, (tx) =>
      contactRepo.listForPerson(tx, personId, VIEWER))
    expect(rows).toEqual([])
  })

  // Mutation this catches: the guard removed from reveal — the one that
  // actually decrypts. Asserting the ERROR TYPE, not just "throws": a viewer
  // refusal and a removed-person refusal must both be ContactAccessDenied, so
  // this also pins that the guard is reached before mayReadContact rather than
  // falling through to a generic Error.
  it('reveal refuses once the person is removed, even for a permitted viewer', async () => {
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, personId, TEST_ACTOR))
    await expect(
      withTenant(tenantId, (tx) => contactRepo.reveal(tx, contactId, VIEWER)),
    ).rejects.toThrow(ContactAccessDenied)
  })

  // The exposure as a user meets it: the details page's Contacts tab. Goes
  // through the query layer, not the repo, so a fix applied only at the repo
  // while the page assembled its own read would still fail here.
  it('the details-page contacts query returns nothing for a removed person', async () => {
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, personId, TEST_ACTOR))
    const rows = await withTenant(tenantId, (tx) =>
      getContactsForPerson(tx, personId, VIEWER))
    expect(rows).toEqual([])
  })

  // Undo-safety is the reason this is a read filter rather than a
  // suppress-on-delete cascade. Mutation it catches: someone "improving" the
  // fix into mass suppression at delete time, which would leave the contacts
  // hidden after the removal is undone and need per-row bookkeeping to reverse.
  it('restoring the person restores the contacts, with no bookkeeping', async () => {
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, personId, TEST_ACTOR))
    await adminQuery(`UPDATE person SET deleted_at = NULL, deleted_by = NULL WHERE id = $1`, [personId])
    const { rows, value } = await withTenant(tenantId, async (tx) => ({
      rows: await contactRepo.listForPerson(tx, personId, VIEWER),
      value: await contactRepo.reveal(tx, contactId, VIEWER),
    }))
    expect(rows).toHaveLength(1)
    expect(value).toBe('+15551230000')
  })
})
