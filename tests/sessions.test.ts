import { describe, it, expect, beforeEach } from 'vitest'
import { createSession, getSessionUser, revokeSession, revokeAllSessions, revokeOtherSessions } from '@/lib/auth/sessions'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session CASCADE')
  const r = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('t@example.com', 'T') RETURNING id`)
  userId = r.rows[0].id
})

describe('sessions', () => {
  it('create → get returns the user; token is not stored in plaintext', async () => {
    const { token } = await createSession(userId)
    const got = await getSessionUser(token)
    expect(got?.user.email).toBe('t@example.com')
    const raw = await adminQuery(`SELECT token_hash FROM session`)
    expect(raw.rows[0].token_hash).not.toBe(token)
  })
  it('expired session returns null', async () => {
    const { token } = await createSession(userId)
    await adminQuery(`UPDATE session SET expires_at = now() - interval '1 minute'`)
    expect(await getSessionUser(token)).toBeNull()
  })
  it('revoked session returns null immediately (server-side sign-out)', async () => {
    const { token } = await createSession(userId)
    await revokeSession(token)
    expect(await getSessionUser(token)).toBeNull()
  })
  it('rolling expiry: stale lastSeen extends expiry', async () => {
    const { token } = await createSession(userId)
    await adminQuery(`UPDATE session SET last_seen_at = now() - interval '7 hours', expires_at = now() + interval '1 day'`)
    await getSessionUser(token)
    const r = await adminQuery(`SELECT expires_at > now() + interval '29 days' AS extended FROM session`)
    expect(r.rows[0].extended).toBe(true)
  })
  it('revokeAllSessions kills every session for the user', async () => {
    const a = await createSession(userId); const b = await createSession(userId)
    await revokeAllSessions(userId)
    expect(await getSessionUser(a.token)).toBeNull()
    expect(await getSessionUser(b.token)).toBeNull()
  })
  it('garbage token returns null', async () => {
    expect(await getSessionUser('not-a-token')).toBeNull()
  })

  // Used after a password change. revokeAllSessions is the wrong tool there: it
  // would sign the user out of the browser they just changed it in, so the
  // successful path ends at a login screen. Keeping the current session and
  // dropping every other one is what makes a password change actually evict
  // anyone else holding a session on the account.
  it('revokeOtherSessions drops every session but the one named', async () => {
    const keep = await createSession(userId)
    const other = await createSession(userId)
    const kept = await getSessionUser(keep.token)

    await revokeOtherSessions(userId, kept!.sessionId)

    expect(await getSessionUser(keep.token)).not.toBeNull()
    expect(await getSessionUser(other.token)).toBeNull()
  })

  it('revokeOtherSessions leaves another user entirely alone', async () => {
    const r = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('other@example.com', 'O') RETURNING id`)
    const stranger = await createSession(r.rows[0].id)
    const mine = await createSession(userId)
    const kept = await getSessionUser(mine.token)

    await revokeOtherSessions(userId, kept!.sessionId)

    expect(await getSessionUser(stranger.token)).not.toBeNull()
  })
})
