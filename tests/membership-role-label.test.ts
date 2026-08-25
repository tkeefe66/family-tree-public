import { describe, it, expect } from 'vitest'
import {
  MEMBERSHIP_ROLE_LABEL, MEMBERSHIP_ROLE_BLURB, type MembershipRole,
} from '@/app/(authed)/t/[slug]/members/role-label'

const ALL_ROLES: MembershipRole[] = ['CURATOR', 'MEMBER']

describe('membership role → what the members table shows', () => {
  // Total Records rather than a switch, same as invites/status-label.ts: a
  // third role with no entry renders `undefined` in the table, which no type
  // error and no build failure would ever surface.
  it('labels and describes every role, with no blanks', () => {
    for (const role of ALL_ROLES) {
      expect(MEMBERSHIP_ROLE_LABEL[role], role).toBeTruthy()
      expect(MEMBERSHIP_ROLE_BLURB[role], role).toBeTruthy()
    }
    expect(Object.keys(MEMBERSHIP_ROLE_LABEL).sort()).toEqual([...ALL_ROLES].sort())
    expect(Object.keys(MEMBERSHIP_ROLE_BLURB).sort()).toEqual([...ALL_ROLES].sort())
  })

  it('never shows the raw enum name to a reader', () => {
    for (const role of ALL_ROLES) {
      expect(MEMBERSHIP_ROLE_LABEL[role]).not.toBe(role)
    }
  })

  // D1's finding: a MEMBER is a full editor of the tree who can also invite
  // more members, and the bare word does not say so. These assertions are the
  // finding turned into something that fails if the copy is softened back.
  it('says a member can edit and can invite', () => {
    const blurb = MEMBERSHIP_ROLE_BLURB.MEMBER.toLowerCase()
    expect(blurb).toMatch(/edit/)
    expect(blurb).toMatch(/invite/)
  })

  it('says a curator can do that plus manage members and undo', () => {
    const blurb = MEMBERSHIP_ROLE_BLURB.CURATOR.toLowerCase()
    expect(blurb).toMatch(/edit/)
    expect(blurb).toMatch(/invite/)
    expect(blurb).toMatch(/member/)
    expect(blurb).toMatch(/undo/)
  })

  // The two must not read as though one is read-only. Neither is.
  it('never describes a member as view-only', () => {
    expect(MEMBERSHIP_ROLE_BLURB.MEMBER.toLowerCase()).not.toMatch(/read[- ]only|view only/)
  })
})
