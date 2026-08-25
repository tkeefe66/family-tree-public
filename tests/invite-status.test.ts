// tests/invite-status.test.ts
import { describe, it, expect } from 'vitest'
import { inviteStatus, isPending } from '@/lib/invites/status'

const NOW = new Date('2026-08-07T12:00:00Z')
const future = new Date('2026-08-14T12:00:00Z')
const past = new Date('2026-08-01T12:00:00Z')

describe('inviteStatus', () => {
  it('is PENDING when unconsumed, unrevoked and unexpired', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: null, expiresAt: future }, NOW)).toBe('PENDING')
  })

  it('is ACCEPTED once consumed', () => {
    expect(inviteStatus({ consumedAt: past, revokedAt: null, expiresAt: future }, NOW)).toBe('ACCEPTED')
  })

  it('is REVOKED once revoked', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: past, expiresAt: future }, NOW)).toBe('REVOKED')
  })

  it('is EXPIRED when the deadline has passed', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: null, expiresAt: past }, NOW)).toBe('EXPIRED')
  })

  // Precedence is where derived status goes wrong: an expired invite that was
  // also revoked must read REVOKED (a deliberate act outranks a deadline), and
  // an expired invite that was accepted before expiry must read ACCEPTED.
  it('ranks REVOKED above EXPIRED', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: past, expiresAt: past }, NOW)).toBe('REVOKED')
  })

  it('ranks ACCEPTED above EXPIRED', () => {
    expect(inviteStatus({ consumedAt: past, revokedAt: null, expiresAt: past }, NOW)).toBe('ACCEPTED')
  })

  it('ranks REVOKED above ACCEPTED when both somehow exist', () => {
    expect(inviteStatus({ consumedAt: past, revokedAt: past, expiresAt: future }, NOW)).toBe('REVOKED')
  })

  it('treats the exact expiry instant as still pending', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: null, expiresAt: NOW }, NOW)).toBe('PENDING')
  })
})

describe('isPending', () => {
  it('is true only for PENDING', () => {
    expect(isPending({ consumedAt: null, revokedAt: null, expiresAt: future }, NOW)).toBe(true)
    expect(isPending({ consumedAt: past, revokedAt: null, expiresAt: future }, NOW)).toBe(false)
    expect(isPending({ consumedAt: null, revokedAt: past, expiresAt: future }, NOW)).toBe(false)
    expect(isPending({ consumedAt: null, revokedAt: null, expiresAt: past }, NOW)).toBe(false)
  })
})
