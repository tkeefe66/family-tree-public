// tests/invite-status-label.test.ts
import { describe, it, expect } from 'vitest'
import {
  INVITE_STATUS_LABEL, INVITE_STATUS_TONE, isRevocable,
} from '@/app/(authed)/t/[slug]/invites/status-label'
import { inviteStatus, type InviteStatus } from '@/lib/invites/status'

const ALL_STATUSES: InviteStatus[] = ['PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED']

describe('invite status → what the invites table shows', () => {
  // Totality is the whole point of these being Records: a status with no entry
  // renders `undefined` in the table (and an undefined CSS class), which no
  // type error and no build failure would ever surface.
  it('labels every status, with no blanks', () => {
    for (const status of ALL_STATUSES) {
      expect(INVITE_STATUS_LABEL[status], status).toBeTruthy()
    }
    expect(Object.keys(INVITE_STATUS_LABEL).sort()).toEqual([...ALL_STATUSES].sort())
  })

  it('never shows the raw enum name to a reader', () => {
    for (const status of ALL_STATUSES) {
      expect(INVITE_STATUS_LABEL[status]).not.toBe(status)
    }
  })

  it('gives every status a tone, and collapses the two dead states onto one', () => {
    expect(Object.keys(INVITE_STATUS_TONE).sort()).toEqual([...ALL_STATUSES].sort())
    expect(INVITE_STATUS_TONE.PENDING).toBe('live')
    expect(INVITE_STATUS_TONE.ACCEPTED).toBe('done')
    // EXPIRED and REVOKED read the same to the eye — only their labels differ.
    expect(INVITE_STATUS_TONE.EXPIRED).toBe(INVITE_STATUS_TONE.REVOKED)
    expect(INVITE_STATUS_TONE.EXPIRED).toBe('inert')
  })

  it('offers Cancel on PENDING only', () => {
    expect(isRevocable('PENDING')).toBe(true)
    for (const status of ALL_STATUSES.filter((s) => s !== 'PENDING')) {
      expect(isRevocable(status), status).toBe(false)
    }
  })

  // The table's Cancel button and _revokeInvite's own guard must agree: a
  // button offered for a row the action would refuse is a guaranteed error
  // message, and a button withheld from a row it would accept is a dead end.
  // Driving both off inviteStatus() proves they agree on real row shapes, not
  // just on the four literals above.
  it('agrees with the derived status of real row shapes', () => {
    const now = new Date('2026-08-07T12:00:00Z')
    const future = new Date('2026-08-14T12:00:00Z')
    const past = new Date('2026-08-01T12:00:00Z')

    const live = { consumedAt: null, revokedAt: null, expiresAt: future }
    const expired = { consumedAt: null, revokedAt: null, expiresAt: past }
    const revoked = { consumedAt: null, revokedAt: past, expiresAt: future }
    const accepted = { consumedAt: past, revokedAt: null, expiresAt: future }

    expect(isRevocable(inviteStatus(live, now))).toBe(true)
    expect(isRevocable(inviteStatus(expired, now))).toBe(false)
    expect(isRevocable(inviteStatus(revoked, now))).toBe(false)
    expect(isRevocable(inviteStatus(accepted, now))).toBe(false)
  })
})
