import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { personRepo, contactRepo } from '@/lib/db/repos'
import { ActionError, type MemberCtx } from '@/lib/actions/context'
import { _addContact } from '@/lib/actions/contacts'
import { adminQuery, resetDomainTables } from './helpers/db'

// A contact whose normalised value is empty is not a contact. Before this
// guard, PHONE_MOBILE/PHONE_HOME/EMAIL/ADDRESS all stored '' happily: phone
// used to be caught as a side effect of E.164 validation, which stopped
// refusing anything on 2026-08-13, and address had always stored raw so a
// single space passed the form's `required` attribute and landed as a blank
// row. The guard lives in contactRepo (add + update) so all seven types are
// covered in one place rather than four per-type checks that drift.

const NON_SOCIAL = ['PHONE_MOBILE', 'PHONE_HOME', 'EMAIL', 'ADDRESS'] as const
const SOCIAL = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM'] as const
const BLANK_INPUTS = ['', ' ', '   ', '\t', '\n  \t '] as const

const BLANK_MESSAGE = /blank contact detail cannot be saved/i
const VIEWER = { userId: '11111111-1111-1111-1111-111111111111', role: 'CURATOR' as const }

let tenantId: string
let personId: string
let userId: string
let ctx: MemberCtx

beforeEach(async () => {
  await resetDomainTables()
  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Blank Family', 'blank-family') RETURNING id`)
  tenantId = t.rows[0].id
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('c@example.com', 'Curator') RETURNING id`)
  userId = u.rows[0].id

  personId = await withTenant(tenantId, async (tx) => (await personRepo.create(tx, { createdBy: userId, tenantId })).id)
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`, [tenantId, userId])
  const [row] = await db.select().from(appUser).where(eq(appUser.id, userId))
  ctx = { user: row, tenantId, role: 'CURATOR', linkedPersonId: null }
})

async function countContacts(): Promise<number> {
  const res = await adminQuery(`SELECT count(*)::int AS n FROM contact_method WHERE person_id = $1`, [personId])
  return res.rows[0].n
}

describe('contactRepo.add refuses a blank value', () => {
  // THE headline regression. Catches an implementation with no guard at all —
  // exactly the state before this change, where a blank phone stored '' and a
  // whitespace address stored ''. It also catches a guard written against the
  // RAW input (`input.rawValue === ''`) rather than the NORMALISED one: every
  // row here except the first is non-empty as typed and only becomes empty
  // after normalize(), so a raw-value check passes the '' case and fails all
  // the others.
  it.each(
    NON_SOCIAL.flatMap((type) => BLANK_INPUTS.map((rawValue) => ({ type, rawValue }))),
  )('refuses $type given %j', async ({ type, rawValue }) => {
    await expect(withTenant(tenantId, (tx) => contactRepo.add(tx, {
      addedBy: userId,
      tenantId, personId, type, rawValue,
    }))).rejects.toThrow(BLANK_MESSAGE)
  })

  // Catches a guard placed AFTER the insert. That version would also reject,
  // so the message assertion above cannot tell the two apart — only the row
  // count can. A refusal that still writes the row is worse than no refusal:
  // the user is told nothing saved while a blank row sits on the profile.
  it('writes no row when it refuses', async () => {
    await expect(withTenant(tenantId, (tx) => contactRepo.add(tx, {
      addedBy: userId,
      tenantId, personId, type: 'ADDRESS', rawValue: '   ',
    }))).rejects.toThrow(BLANK_MESSAGE)
    expect(await countContacts()).toBe(0)
  })

  // Catches an over-broad guard that refuses more than blanks — e.g. one that
  // tested `!value` against a normalised phone, or trimmed the value it stored
  // as well as the one it checked. Each of these is a real value that must
  // still round-trip exactly.
  it.each([
    { type: 'PHONE_MOBILE' as const, rawValue: '212-555-0142', stored: '+12125550142' },
    { type: 'PHONE_HOME' as const, rawValue: '087 123 4567', stored: '087 123 4567' },
    { type: 'EMAIL' as const, rawValue: '  Ada@Example.COM ', stored: 'ada@example.com' },
    { type: 'ADDRESS' as const, rawValue: '  47 Harbour Road  ', stored: '47 Harbour Road' },
  ])('still saves a real $type', async ({ type, rawValue, stored }) => {
    const revealed = await withTenant(tenantId, async (tx) => {
      const c = await contactRepo.add(tx, { addedBy: userId, tenantId, personId, type, rawValue })
      return contactRepo.reveal(tx, c.id, { ...VIEWER, personId })
    })
    expect(revealed).toBe(stored)
  })
})

describe('contactRepo.add stores an optional sourceId', () => {
  it('add() stores an optional sourceId', async () => {
    const source = await adminQuery(
      `INSERT INTO source (tenant_id, type, title) VALUES ($1, 'ORAL', 'x') RETURNING id`,
      [tenantId],
    )
    const sourceId = source.rows[0].id
    const row = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      tenantId, personId, type: 'PHONE_MOBILE', rawValue: '6175550148',
      addedBy: userId, sourceId,
    }))
    expect(row.sourceId).toBe(sourceId)
  })
})

describe('the three social types keep their own messages', () => {
  // The brief's explicit question, pinned. normalizeSocialProfile already
  // refuses empty input with a message that NAMES THE PLATFORM, and it runs
  // inside normalize() — before the blank guard. This catches the guard being
  // hoisted above normalize() "to cover all seven types uniformly", which
  // would silently downgrade three specific, actionable messages ("Enter the
  // LinkedIn handle or the full profile link.") to one generic one. The
  // not.toThrow assertion is the discriminating half: a test that only checked
  // for /LinkedIn/i would still pass if both messages were somehow reported.
  it.each(
    SOCIAL.flatMap((type) => BLANK_INPUTS.map((rawValue) => ({ type, rawValue }))),
  )('$type given %j names the platform, not the generic blank message', async ({ type, rawValue }) => {
    const err = await withTenant(tenantId, (tx) => contactRepo.add(tx, {
      addedBy: userId,
      tenantId, personId, type, rawValue,
    })).catch((e: Error) => e)

    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(new RegExp(type === 'LINKEDIN' ? 'LinkedIn' : type, 'i'))
    expect((err as Error).message).not.toMatch(BLANK_MESSAGE)
  })
})

describe('contactRepo.update refuses a blank value', () => {
  // Catches the guard being added to add() only. Without it, editing an
  // existing contact to a blank value is strictly worse than creating one:
  // it DESTROYS a value that was there. The reveal is what proves the stored
  // value survived — a test that only asserted the throw would pass against
  // an implementation that refused after the UPDATE had already landed.
  it.each(BLANK_INPUTS)('refuses %j and leaves the stored value intact', async (rawValue) => {
    const id = await withTenant(tenantId, async (tx) => (await contactRepo.add(tx, {
      addedBy: userId,
      tenantId, personId, type: 'EMAIL', rawValue: 'ada@example.com',
    })).id)

    await expect(withTenant(tenantId, (tx) => contactRepo.update(tx, id, rawValue, userId)))
      .rejects.toThrow(BLANK_MESSAGE)

    const revealed = await withTenant(tenantId, (tx) => contactRepo.reveal(tx, id, { ...VIEWER, personId }))
    expect(revealed).toBe('ada@example.com')
  })

  // Catches a guard that forgot `rawValue === null` is "leave the value
  // alone", not "an empty value". That mistake would break the entire
  // visibility-narrowing path — the reason rawValue became optional at all —
  // by demanding a curator retype a value they may not even be able to read.
  it('still allows a visibility-only edit, which passes a null value', async () => {
    const id = await withTenant(tenantId, async (tx) => (await contactRepo.add(tx, {
      addedBy: userId,
      tenantId, personId, type: 'EMAIL', rawValue: 'ada@example.com', visibility: 'MEMBERS',
    })).id)

    await withTenant(tenantId, (tx) => contactRepo.update(tx, id, null, userId, 'CURATORS'))

    const after = await adminQuery(`SELECT visibility FROM contact_method WHERE id = $1`, [id])
    expect(after.rows[0].visibility).toBe('CURATORS')
    const revealed = await withTenant(tenantId, (tx) => contactRepo.reveal(tx, id, { ...VIEWER, personId }))
    expect(revealed).toBe('ada@example.com')
  })
})

describe('the refusal reaches the user', () => {
  // Catches a missing asUserFacing branch in src/lib/actions/contacts.ts.
  // BlankContactValue is thrown from the db layer, which cannot construct an
  // ActionError (src/lib/db/** must never import src/lib/actions/**), so
  // without the conversion wrapAction logs it and returns the generic
  // 'Something went wrong — nothing was saved.' — leaving someone staring at a
  // form with no idea which field is empty. Asserting the ERROR CLASS, not
  // just the text, is what makes this discriminating: only an ActionError is
  // passed through verbatim by wrapAction.
  it('_addContact raises a user-facing ActionError, not a generic failure', async () => {
    const err = await withTenant(tenantId, (tx) => _addContact(ctx, tx, {
      personId, type: 'PHONE_MOBILE', rawValue: '   ',
    })).catch((e: Error) => e)

    expect(err).toBeInstanceOf(ActionError)
    expect((err as Error).message).toMatch(BLANK_MESSAGE)
  })
})
