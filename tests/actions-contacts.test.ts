import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser, contactAccess, contactMethod } from '@/lib/db/schema'
import { personRepo, contactRepo } from '@/lib/db/repos'
import { createSession } from '@/lib/auth/sessions'
import { wrapAction, ActionError, type MemberCtx } from '@/lib/actions/context'
import {
  _addContact, _updateContact, _suppressContact, _revealContact, _revealContactForToken,
} from '@/lib/actions/contacts'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

// The internals are exercised directly (hand-built ctx, inside withTenant)
// for every action below — same pattern as tests/actions-person.test.ts and
// tests/actions-story.test.ts. revealContactAction additionally gets an
// end-to-end pass through _revealContactForToken (mirrors
// _createPersonForToken) proving the session -> membership -> tenant
// plumbing actually connects; see the comment on _revealContactForToken in
// src/lib/actions/contacts.ts for why reveal is the one action that needs it.

let tenantId: string
let memberUserId: string
let curatorUserId: string
let ownPersonId: string
let strangerId: string
let removedPersonId: string
let contactId: string
let selfVisibleOnStranger: string
let memberCtx: MemberCtx
let curatorCtx: MemberCtx

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session CASCADE')

  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Contacts Family', 'contacts-family') RETURNING id`)
  tenantId = t.rows[0].id

  const mu = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('member@example.com', 'Member') RETURNING id`)
  memberUserId = mu.rows[0].id
  const cu = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('curator@example.com', 'Curator') RETURNING id`)
  curatorUserId = cu.rows[0].id

  const seeded = await withTenant(tenantId, async (tx) => {
    const own = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
    const stranger = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
    const removed = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
    await personRepo.softDelete(tx, removed.id, memberUserId)
    // MEMBERS-visible contact on ownPersonId: readable/writable by the
    // member who owns it, and the fixture reveal target.
    const contact = await contactRepo.add(tx, {
      tenantId, personId: own.id, type: 'EMAIL', rawValue: 'ada@example.com',
      visibility: 'MEMBERS', addedBy: memberUserId,
    })
    // SELF-visible contact on strangerId: not the member's own person and
    // not MEMBERS/CURATORS-visible, so memberCtx can never read it — the
    // refused-reveal fixture.
    const selfContact = await contactRepo.add(tx, {
      tenantId, personId: stranger.id, type: 'EMAIL', rawValue: 'stranger@example.com',
      visibility: 'SELF', addedBy: memberUserId,
    })
    return {
      ownId: own.id, strangerId: stranger.id, removedId: removed.id,
      contactId: contact.id, selfId: selfContact.id,
    }
  })
  ownPersonId = seeded.ownId
  strangerId = seeded.strangerId
  removedPersonId = seeded.removedId
  contactId = seeded.contactId
  selfVisibleOnStranger = seeded.selfId

  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
    [tenantId, memberUserId, ownPersonId],
  )
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
    [tenantId, curatorUserId],
  )

  const [memberUser] = await db.select().from(appUser).where(eq(appUser.id, memberUserId))
  const [curatorUser] = await db.select().from(appUser).where(eq(appUser.id, curatorUserId))
  memberCtx = { user: memberUser, tenantId, role: 'MEMBER', linkedPersonId: ownPersonId }
  curatorCtx = { user: curatorUser, tenantId, role: 'CURATOR', linkedPersonId: null }
})

describe('_addContact', () => {
  it('a member may add a contact on their own person', async () => {
    const out = await withTenant(tenantId, (tx) => _addContact(memberCtx, tx, {
      personId: ownPersonId, type: 'EMAIL', rawValue: 'newmail@example.com',
    }))
    expect(out.contactId).toBeTruthy()
  })

  it('a member may not add a contact on someone else', async () => {
    await expect(withTenant(tenantId, (tx) => _addContact(memberCtx, tx, {
      personId: strangerId, type: 'EMAIL', rawValue: 'a@example.com',
    }))).rejects.toThrow('Only a curator can change contact details for someone else.')
  })

  it('a curator may add a contact on anyone', async () => {
    const out = await withTenant(tenantId, (tx) => _addContact(curatorCtx, tx, {
      personId: strangerId, type: 'LINKEDIN', rawValue: 'ada-lovelace',
    }))
    expect(out.contactId).toBeTruthy()
  })

  // Would fail if asUserFacing were missing (SocialHandleError, not
  // ActionError, would come out) or if the message weren't passed through
  // verbatim (a generic wrapAction-style message would come out instead).
  it('a bad handle comes back as a user-facing ActionError, not a raw crash', async () => {
    let caught: unknown
    try {
      await withTenant(tenantId, (tx) => _addContact(memberCtx, tx, {
        personId: ownPersonId, type: 'FACEBOOK', rawValue: '@',
      }))
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(ActionError)
    expect((caught as Error).message).toMatch(/Facebook handle or the full profile link/i)
  })

  // The 2026-08-13 rule, end to end through the real add → reveal path:
  // ANY phone number saves. This exact number was REFUSED before — an Irish
  // local number under normalizePhoneE164's hard-coded defaultCountry 'US' —
  // which meant half the family could not record a phone at all. Fails
  // against that implementation on the add (it threw), and fails against a
  // "store something close enough" one on the reveal (the value comes back
  // character for character as typed, not reinterpreted as a US number).
  it('an Irish local number saves and reveals exactly as typed', async () => {
    const typed = '087 990 1234'
    const out = await withTenant(tenantId, (tx) => _addContact(memberCtx, tx, {
      personId: ownPersonId, type: 'PHONE_MOBILE', rawValue: typed,
    }))
    const revealed = await withTenant(tenantId, (tx) => _revealContact(memberCtx, tx, {
      contactId: out.contactId,
    }))
    expect(revealed).toEqual({ value: typed })
  })

  // The other half: an extension is PRESERVED now, not refused and not
  // dropped. Would fail against the old refusal (the add threw) and against
  // returning parsed.number (the reveal would give '+16465550199' — a number
  // this caller never typed, which nothing on the row could distinguish from
  // one they did). The recognised control below proves the raw-value arm did
  // not swallow canonicalisation with it.
  it('a phone with an extension keeps the extension; a recognised one still canonicalises', async () => {
    const withExt = await withTenant(tenantId, (tx) => _addContact(memberCtx, tx, {
      personId: ownPersonId, type: 'PHONE_MOBILE', rawValue: '+1 646 555 0199 x123',
    }))
    expect(await withTenant(tenantId, (tx) => _revealContact(memberCtx, tx, {
      contactId: withExt.contactId,
    }))).toEqual({ value: '+1 646 555 0199 x123' })

    const plain = await withTenant(tenantId, (tx) => _addContact(memberCtx, tx, {
      personId: ownPersonId, type: 'PHONE_HOME', rawValue: '(212) 555-0142',
    }))
    expect(await withTenant(tenantId, (tx) => _revealContact(memberCtx, tx, {
      contactId: plain.contactId,
    }))).toEqual({ value: '+12125550142' })
  })

  // ADDRESS had zero coverage at the repo or action layer before the address
  // review, despite being the type the spec calls the most sensitive thing
  // this schema holds. Round-trips it through the same path a form uses:
  // would fail if normalize()'s fall-through arm mangled the value, or if any
  // step in add -> reveal turned out to have a type predicate after all.
  it('an ADDRESS round-trips through add and reveal unchanged', async () => {
    const address = '47 Harbour Road, Skibbereen, Co. Cork, P81 XY42'
    const out = await withTenant(tenantId, (tx) => _addContact(memberCtx, tx, {
      personId: ownPersonId, type: 'ADDRESS', rawValue: address, visibility: 'SELF',
    }))
    const revealed = await withTenant(tenantId, (tx) => _revealContact(memberCtx, tx, {
      contactId: out.contactId,
    }))
    expect(revealed).toEqual({ value: address })

    // ...and the plaintext is not what got written to the column.
    const raw = await adminQuery(
      `SELECT value_encrypted FROM contact_method WHERE id = $1`, [out.contactId])
    expect(Buffer.from(raw.rows[0].value_encrypted).toString('latin1')).not.toContain('Harbour Road')
  })

  // curatorCtx, not memberCtx: assertMayWrite runs first, and memberCtx
  // isn't permitted on removedPersonId regardless — that would make this
  // test pass even if the removed-person guard were missing entirely.
  // curatorCtx clears the permission check so the guard below is what's
  // actually under test; would fail if _addContact used a bare
  // personRepo.get (no deletedAt filter) instead of requireLivePerson.
  it('a removed person refuses new contacts even for a curator', async () => {
    await expect(withTenant(tenantId, (tx) => _addContact(curatorCtx, tx, {
      personId: removedPersonId, type: 'EMAIL', rawValue: 'a@example.com',
    }))).rejects.toThrow(/removed from the tree/i)
  })
})

describe('_updateContact', () => {
  it('a member may update a contact on their own person', async () => {
    await withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId, rawValue: 'ada-updated@example.com',
    }))
    const row = await adminQuery(`SELECT value_hash FROM contact_method WHERE id = $1`, [contactId])
    expect(row.rows[0].value_hash).toBeTruthy()
  })

  // Would fail if _updateContact didn't call assertMayWrite at all, or
  // called it after the write.
  it('a member may not update a contact on someone else', async () => {
    const strangerContact = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      addedBy: TEST_ACTOR,
      tenantId, personId: strangerId, type: 'EMAIL', rawValue: 'x@example.com',
    }))
    await expect(withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId: strangerContact.id, rawValue: 'y@example.com',
    }))).rejects.toThrow('Only a curator can change contact details for someone else.')
  })

  // Would fail if _updateContact used contactRepo.get without checking
  // suppressedAt, silently reviving a suppressed row via an edit.
  it('refuses to update a suppressed contact', async () => {
    await withTenant(tenantId, (tx) => contactRepo.suppress(tx, contactId, memberUserId))
    await expect(withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId, rawValue: 'zzz@example.com',
    }))).rejects.toThrow('That contact detail no longer exists.')
  })

  it('refuses to update a contact id that does not exist', async () => {
    await expect(withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId: '00000000-0000-0000-0000-000000000000', rawValue: 'zzz@example.com',
    }))).rejects.toThrow('That contact detail no longer exists.')
  })

  // The address review's BLOCKING finding 2. UpdateContactInput was
  // {contactId, rawValue}, so a contact saved as MEMBERS could NEVER be
  // narrowed — the over-share was permanent and the only escape (Remove and
  // re-add) is not undoable. Reads the stored column back rather than the
  // action's return value, which is null and would prove nothing.
  it('narrows an over-shared contact from MEMBERS to SELF', async () => {
    const before = await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [contactId])
    expect(before.rows[0].visibility).toBe('MEMBERS') // the fixture's starting point

    await withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId, visibility: 'SELF',
    }))

    const after = await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [contactId])
    expect(after.rows[0].visibility).toBe('SELF')
  })

  // Narrowing must not force the editor to retype a value they may not be
  // able to read — a curator tightening someone else's address has no
  // business having to know it. Would fail if the repo re-encrypted on a null
  // rawValue (the reveal would come back as '' or throw) or if the action
  // required rawValue at all.
  it('a visibility-only edit leaves the stored value untouched', async () => {
    await withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId, visibility: 'CURATORS',
    }))
    // memberCtx owns ownPersonId, so it can still read its own CURATORS row.
    const revealed = await withTenant(tenantId, (tx) => _revealContact(memberCtx, tx, { contactId }))
    expect(revealed).toEqual({ value: 'ada@example.com' })
  })

  // Widening and narrowing are both writes on someone's contacts, so the
  // permission check has to cover the new field too. Would fail if the
  // visibility branch had been added anywhere ahead of assertMayWrite — the
  // exact shape of mistake that turns a correction path into a way for any
  // member to publish a stranger's private address to the whole tree.
  it('a member may not change visibility on someone else\'s contact', async () => {
    const strangerContact = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      addedBy: TEST_ACTOR,
      tenantId, personId: strangerId, type: 'ADDRESS',
      rawValue: '1 Private Lane, Bantry', visibility: 'SELF',
    }))
    await expect(withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId: strangerContact.id, visibility: 'MEMBERS',
    }))).rejects.toThrow('Only a curator can change contact details for someone else.')

    const after = await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [strangerContact.id])
    expect(after.rows[0].visibility).toBe('SELF') // refused, and nothing moved
  })

  // Both fields optional means "submit an empty form" is now expressible.
  // Would fail if that degraded into a silent no-op the user reads as success.
  it('refuses an edit that changes nothing', async () => {
    await expect(withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId, rawValue: '   ',
    }))).rejects.toThrow(/Nothing to save/i)
  })

  // The re-review's smaller finding. The form ALWAYS renders the visibility
  // select, so input.visibility is never undefined from the UI and the
  // absent-keys version of the guard above was unreachable there: a blank
  // submit ran a same-value UPDATE, bumped updated_at, wrote no revision, and
  // told the user it saved. Would fail against a guard that only checks for
  // an absent key rather than comparing against the stored row — which is the
  // shape this had until now.
  it('refuses a blank submit that re-posts the row\'s current visibility', async () => {
    const before = await adminQuery(
      `SELECT visibility, updated_at FROM contact_method WHERE id = $1`, [contactId])
    expect(before.rows[0].visibility).toBe('MEMBERS')

    await expect(withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId, rawValue: '', visibility: 'MEMBERS', // exactly what the form posts untouched
    }))).rejects.toThrow(/Nothing to save/i)

    // ...and it really was a no-op, not a refusal after a write.
    const after = await adminQuery(
      `SELECT updated_at FROM contact_method WHERE id = $1`, [contactId])
    expect(after.rows[0].updated_at).toEqual(before.rows[0].updated_at)
  })

  // Value and visibility in one submit is what the form actually posts.
  it('changes value and visibility together', async () => {
    await withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId, rawValue: 'ada-new@example.com', visibility: 'CURATORS',
    }))
    const revealed = await withTenant(tenantId, (tx) => _revealContact(memberCtx, tx, { contactId }))
    expect(revealed).toEqual({ value: 'ada-new@example.com' })
    const after = await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [contactId])
    expect(after.rows[0].visibility).toBe('CURATORS')
  })
})

// The defect this wave INTRODUCED, caught by its own re-review and closed
// before merge (GATE-contacts.md, instance 7). Making visibility editable gave
// mayWriteContactsOn — true for any curator on anyone — the power to widen a
// row, while contactRepo.get is deliberately unfiltered. So a curator could
// promote a SELF contact they may not read to MEMBERS and then reveal it,
// defeating the only guarantee SELF makes. _updateContact now requires
// mayReadContact before any visibility change.
describe('_updateContact — read-before-widen (the SELF escalation)', () => {
  // THE test. Runs the whole escalation as a sequence rather than asserting
  // the guard in isolation, because the guard is not the point — the value
  // the curator ends up holding is.
  //
  // What each direction actually demonstrates, stated precisely because the
  // two are not symmetric. GREEN (post-fix): all four steps run, so the
  // complete sequence is what passes — refused, refused, unmoved, still
  // refused. RED (pre-fix): vitest aborts at the FIRST failing assertion,
  // which is the widen — `promise resolved "null" instead of rejecting`. The
  // reveal step never executes in that direction, so this test alone does not
  // show the curator reading the value. That half was demonstrated separately
  // by a throwaway four-step script run against fb739fd's behaviour before
  // the fix was written, whose output is in the report: widen ok:true,
  // stored visibility MEMBERS, reveal ok:true with the plaintext. Do not read
  // the red output as proving more than it does.
  it('a curator cannot widen a SELF contact they may not read, and still cannot read it after trying', async () => {
    // Baseline: the curator genuinely cannot read this row to begin with.
    await expect(withTenant(tenantId, (tx) => _revealContact(curatorCtx, tx, {
      contactId: selfVisibleOnStranger,
    }))).rejects.toThrow('You do not have access to that contact detail.')

    // The escalation attempt.
    await expect(withTenant(tenantId, (tx) => _updateContact(curatorCtx, tx, {
      contactId: selfVisibleOnStranger, visibility: 'MEMBERS',
    }))).rejects.toThrow('You do not have access to that contact detail.')

    // The row did not move...
    const after = await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [selfVisibleOnStranger])
    expect(after.rows[0].visibility).toBe('SELF')

    // ...and the payoff the whole attempt was for is still refused. This is
    // the assertion that makes the test about the escalation rather than
    // about an error message.
    await expect(withTenant(tenantId, (tx) => _revealContact(curatorCtx, tx, {
      contactId: selfVisibleOnStranger,
    }))).rejects.toThrow('You do not have access to that contact detail.')
  })

  // The refusal must not distinguish "you may not read this" from "no such
  // contact", for the same reason _revealContact collapses them: a curator
  // probing ids must not learn which ones exist. Would fail if the guard grew
  // its own message, which is why the two share one constant.
  it('reads as the same message a refused reveal gives', async () => {
    const denied = await wrapAction(() => withTenant(
      tenantId, (tx) => _revealContact(curatorCtx, tx, { contactId: selfVisibleOnStranger }),
    ))
    const refusedWiden = await wrapAction(() => withTenant(
      tenantId, (tx) => _updateContact(curatorCtx, tx, {
        contactId: selfVisibleOnStranger, visibility: 'MEMBERS',
      }),
    ))
    expect(refusedWiden).toEqual(denied)
    expect(refusedWiden).toEqual({ ok: false, error: 'You do not have access to that contact detail.' })
  })

  // Probing defence: every visibility a curator could submit against an
  // unreadable row must refuse identically, or trying each in turn and
  // watching for 'Nothing to save' would reveal the row's current setting.
  // Would fail if the read check ran AFTER the no-op comparison.
  it('refuses identically whichever visibility is submitted, including the current one', async () => {
    for (const visibility of ['MEMBERS', 'CURATORS', 'SELF'] as const) {
      await expect(withTenant(tenantId, (tx) => _updateContact(curatorCtx, tx, {
        contactId: selfVisibleOnStranger, visibility,
      })), visibility).rejects.toThrow('You do not have access to that contact detail.')
    }
  })

  // The fix must not over-reach into ordinary curation. A MEMBERS row is
  // readable by a curator, so narrowing it is exactly the correction Fix 2
  // exists to enable. Would fail if the guard were written as "curators may
  // never change visibility" or keyed on role instead of on readability.
  it('a curator may narrow a MEMBERS contact, which they can read', async () => {
    const row = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      addedBy: TEST_ACTOR,
      tenantId, personId: strangerId, type: 'ADDRESS',
      rawValue: '9 Bridge Street, Bantry', visibility: 'MEMBERS',
    }))
    await withTenant(tenantId, (tx) => _updateContact(curatorCtx, tx, {
      contactId: row.id, visibility: 'CURATORS',
    }))
    const after = await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [row.id])
    expect(after.rows[0].visibility).toBe('CURATORS')
  })

  // The owner is never locked out of their own row: mayReadContact returns
  // true for the owner regardless of visibility, so a SELF contact stays
  // correctable in both directions by the person it belongs to. Would fail if
  // the guard had been written as `visibility !== 'SELF'` — the tempting
  // shortcut, which would freeze every SELF row permanently.
  it('the owner may change their own SELF contact in either direction', async () => {
    const own = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      tenantId, personId: ownPersonId, type: 'ADDRESS',
      rawValue: '3 Quay Lane, Skibbereen', visibility: 'SELF', addedBy: memberUserId,
    }))
    await withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId: own.id, visibility: 'MEMBERS',
    }))
    expect((await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [own.id])).rows[0].visibility)
      .toBe('MEMBERS')

    await withTenant(tenantId, (tx) => _updateContact(memberCtx, tx, {
      contactId: own.id, visibility: 'SELF',
    }))
    expect((await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [own.id])).rows[0].visibility)
      .toBe('SELF')
  })

  // A value-only edit carries no `visibility` key and must not be caught by
  // the new check — the guard is scoped to the acquisitive act, not to every
  // write on an unreadable row. Would fail if the read check ran
  // unconditionally rather than only when input.visibility is present.
  it('a value-only edit on an unreadable row is unaffected by the new check', async () => {
    await withTenant(tenantId, (tx) => _updateContact(curatorCtx, tx, {
      contactId: selfVisibleOnStranger, rawValue: 'replaced@example.com',
    }))
    const after = await adminQuery(
      `SELECT visibility FROM contact_method WHERE id = $1`, [selfVisibleOnStranger])
    expect(after.rows[0].visibility).toBe('SELF') // still unreadable to the curator
  })

  // THE ACCEPTED COST, pinned so nobody "tidies up" the asymmetry. A curator
  // may still suppress a row they cannot read. That is destructive and hands
  // them nothing, which is exactly what distinguishes it from widening; see
  // mayReadContact's doc comment. Would fail if the read-before-widen rule
  // were generalised to every contact write.
  it('a curator may still SUPPRESS a SELF contact they cannot read (documented, deliberate)', async () => {
    await withTenant(tenantId, (tx) => _suppressContact(curatorCtx, tx, {
      contactId: selfVisibleOnStranger,
    }))
    const after = await adminQuery(
      `SELECT suppressed_at FROM contact_method WHERE id = $1`, [selfVisibleOnStranger])
    expect(after.rows[0].suppressed_at).not.toBeNull()
  })
})

describe('_revealContact', () => {
  it('reveal returns the value for a permitted viewer', async () => {
    const out = await withTenant(tenantId, (tx) => _revealContact(memberCtx, tx, { contactId }))
    expect(out).toEqual({ value: 'ada@example.com' })
  })

  // Would fail if the ContactAccessDenied -> ActionError translation were
  // missing (the raw, non-user-facing ContactAccessDenied message would
  // leak through instead) or used a different message.
  it('reveal refused reads as a single collapsed message', async () => {
    const result = await wrapAction(() => withTenant(
      tenantId, (tx) => _revealContact(memberCtx, tx, { contactId: selfVisibleOnStranger }),
    ))
    expect(result).toEqual({ ok: false, error: 'You do not have access to that contact detail.' })
  })

  // A refused reveal must write no contact_access row. Asserting this with
  // adminQuery *after* the call would be decorative: withTenant rolls back
  // the whole transaction on any thrown error, so a rollback would erase a
  // wrongly-inserted row exactly as cleanly as no insert ever having
  // happened (same subtlety tests/contact-reveal.test.ts documents for the
  // repo layer). Reading mid-transaction, inside the same withTenant
  // callback, is what actually proves the ordering: contactRepo.reveal must
  // check permission and throw BEFORE inserting, not insert-then-roll-back.
  // Security property 4: "refused" and "does not exist" must be
  // indistinguishable to the caller, or an unauthorized viewer could learn a
  // contact exists by noticing the message differs from a made-up id's.
  // Asserting equality between the two results (rather than each against a
  // hardcoded string) is what keeps this pinned through a future reword of
  // either message — a reworded message that drifted between the two call
  // sites would still fail this test even if neither hardcoded string was
  // updated to match.
  it('reveal on a nonexistent contact id reads as the same message as reveal-refused', async () => {
    const refused = await wrapAction(() => withTenant(
      tenantId, (tx) => _revealContact(memberCtx, tx, { contactId: selfVisibleOnStranger }),
    ))
    const nonexistent = await wrapAction(() => withTenant(
      tenantId, (tx) => _revealContact(memberCtx, tx, { contactId: '00000000-0000-0000-0000-000000000000' }),
    ))
    expect(nonexistent).toEqual(refused)
  })

  it('a refused reveal writes no log row, proven mid-transaction', async () => {
    await withTenant(tenantId, async (tx) => {
      await expect(_revealContact(memberCtx, tx, { contactId: selfVisibleOnStranger }))
        .rejects.toThrow(ActionError)
      const rows = await tx.select().from(contactAccess)
        .where(eq(contactAccess.contactId, selfVisibleOnStranger))
      expect(rows).toHaveLength(0)
    })
  })
})

describe('_suppressContact', () => {
  it('suppress hides the contact and is recorded', async () => {
    await withTenant(tenantId, (tx) => _suppressContact(memberCtx, tx, { contactId }))
    const row = await adminQuery(`SELECT suppressed_at FROM contact_method WHERE id = $1`, [contactId])
    expect(row.rows[0].suppressed_at).not.toBeNull()
  })

  it('a member may not suppress a contact belonging to someone else', async () => {
    const strangerContact = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      addedBy: TEST_ACTOR,
      tenantId, personId: strangerId, type: 'EMAIL', rawValue: 'x@example.com',
    }))
    await expect(withTenant(tenantId, (tx) => _suppressContact(memberCtx, tx, {
      contactId: strangerContact.id,
    }))).rejects.toThrow('Only a curator can change contact details for someone else.')

    // Externally observable outcome: worth having, but on its own this does
    // NOT prove the write never ran. withTenant rolls back the whole
    // transaction on any throw, so a wrong statement order (suppress, then
    // throw) would leave suppressed_at null here too, the same way it did
    // before the fix — the rollback erases the evidence either way.
    const row = await adminQuery(`SELECT suppressed_at FROM contact_method WHERE id = $1`, [strangerContact.id])
    expect(row.rows[0].suppressed_at).toBeNull()

    // Discriminates the ordering, the same technique and for the same
    // reason as tests/contact-reveal.test.ts's "never inserts contact_access
    // before the permission check runs, provable mid-transaction": absorb
    // the rejection with `expect(...).rejects` so the withTenant callback
    // itself does not throw and the transaction is never rolled back, then
    // read live, uncommitted state with tx.select(). If _suppressContact
    // ever called contactRepo.suppress before assertMayWrite, this read
    // would see suppressed_at set, right here, before any rollback could
    // hide it.
    await withTenant(tenantId, async (tx) => {
      await expect(_suppressContact(memberCtx, tx, { contactId: strangerContact.id }))
        .rejects.toThrow('Only a curator can change contact details for someone else.')
      const [live] = await tx.select({ suppressedAt: contactMethod.suppressedAt })
        .from(contactMethod).where(eq(contactMethod.id, strangerContact.id))
      expect(live.suppressedAt).toBeNull()
    })
  })
})

describe('revealContactAction end-to-end via the real pipeline (_revealContactForToken)', () => {
  it('drives session -> membership -> tenant -> _revealContact through the actual exported action wiring', async () => {
    const { token } = await createSession(memberUserId)

    const result = await _revealContactForToken(token, 'contacts-family', { contactId })

    expect(result).toEqual({ ok: true, data: { value: 'ada@example.com' } })
    const log = await adminQuery(
      `SELECT contact_id, viewer_id FROM contact_access WHERE contact_id = $1`, [contactId])
    expect(log.rowCount).toBe(1)
    expect(log.rows[0].viewer_id).toBe(memberUserId)
  })

  it('invalid token surfaces as a failed ActionResult, not a throw', async () => {
    const result = await _revealContactForToken('not-a-real-token', 'contacts-family', { contactId })
    expect(result.ok).toBe(false)
  })
})
