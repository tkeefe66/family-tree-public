// src/lib/invites/status.ts

/** Derived, never stored. A status column would be a second source of truth
 * that drifts from the timestamps it summarizes. */
export type InviteStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED'

export type InviteTimestamps = {
  consumedAt: Date | null
  revokedAt: Date | null
  expiresAt: Date
}

/** Precedence, most specific first: a deliberate act (revoke, accept) outranks
 * a passive deadline, and revocation outranks acceptance so a row that somehow
 * holds both never reads as usable. `now` is injectable so tests don't race
 * the clock. Expiry is exclusive — an invite is live *at* its expiry instant. */
export function inviteStatus(row: InviteTimestamps, now: Date = new Date()): InviteStatus {
  if (row.revokedAt !== null) return 'REVOKED'
  if (row.consumedAt !== null) return 'ACCEPTED'
  if (row.expiresAt.getTime() < now.getTime()) return 'EXPIRED'
  return 'PENDING'
}

export function isPending(row: InviteTimestamps, now: Date = new Date()): boolean {
  return inviteStatus(row, now) === 'PENDING'
}
