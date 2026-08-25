import type { InviteStatus } from '@/lib/invites/status'

// The one place a derived InviteStatus becomes something a person reads.
// Both maps are total Records rather than switches or template strings: if a
// fifth status is ever added to InviteStatus, tsc fails here instead of the
// table quietly rendering a raw enum name (or an undefined CSS class).

export const INVITE_STATUS_LABEL: Record<InviteStatus, string> = {
  PENDING: 'Waiting to be accepted',
  ACCEPTED: 'Joined',
  EXPIRED: 'Expired',
  REVOKED: 'Cancelled',
}

/** Three tones, not four: EXPIRED and REVOKED are visually the same thing to
 * the reader — an invite that will never be accepted — and only the label
 * needs to distinguish how it got that way. */
export type InviteStatusTone = 'live' | 'done' | 'inert'

export const INVITE_STATUS_TONE: Record<InviteStatus, InviteStatusTone> = {
  PENDING: 'live',
  ACCEPTED: 'done',
  EXPIRED: 'inert',
  REVOKED: 'inert',
}

/** Mirrors _revokeInvite's own guard in src/lib/actions/invites.ts, which
 * refuses every non-PENDING status. This is the UI half of that rule — the
 * server-side check is the real one; hiding the button just avoids offering
 * an action that is guaranteed to fail. */
export function isRevocable(status: InviteStatus): boolean {
  return status === 'PENDING'
}
