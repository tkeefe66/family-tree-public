import { sql } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { magicLink } from '@/lib/db/schema'
import { generateToken, hashToken } from '@/lib/auth/tokens'
import { sendMail } from '@/lib/email/mailer'
import { assertRateLimit } from '@/lib/rate-limit'

const EXPIRY_MINUTES = 15

// Pragmatic shape check, not full RFC 5322 validation — just enough to reject
// obvious garbage before we touch the rate limiter or send mail.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export async function requestMagicLink(email: string, ip?: string): Promise<void> {
  const normalized = normalizeEmail(email)
  if (!EMAIL_RE.test(normalized)) return // invalid shape: same silent 200 path, no enumeration signal

  await assertRateLimit(`magic:email:${normalized}`, 5, 3600)
  if (ip) await assertRateLimit(`magic:ip:${ip}`, 20, 3600)

  const { token, hash } = generateToken()
  const expiresAt = new Date(Date.now() + EXPIRY_MINUTES * 60 * 1000)

  await db.insert(magicLink).values({
    email: normalized,
    tokenHash: hash,
    expiresAt,
    requestIp: ip,
  })

  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000'
  const link = `${baseUrl}/api/auth/magic/consume?token=${token}`

  await sendMail({
    to: normalized,
    subject: 'Your Family Tree sign-in link',
    text: `Sign in to Family Tree by clicking the link below. It expires in 15 minutes.\n\n${link}\n\nIf you didn't request this, you can ignore this email.`,
    html: `<p>Sign in to Family Tree by clicking the link below. It expires in 15 minutes.</p><p><a href="${link}">${link}</a></p><p>If you didn't request this, you can ignore this email.</p>`,
  })
}

export async function consumeMagicLink(token: string): Promise<{ userId: string } | null> {
  const tokenHash = hashToken(token)

  const res = await db.execute(sql`
    UPDATE magic_link
    SET consumed_at = now()
    WHERE token_hash = ${tokenHash} AND purpose = 'LOGIN' AND consumed_at IS NULL AND expires_at > now()
    RETURNING email`)

  const row = res.rows[0] as { email: string } | undefined
  if (!row) return null

  const userId = await findOrCreateUser(row.email)
  // Consuming a link IS the proof of control of the address, so this is the
  // moment the fact becomes true. COALESCE rather than a plain assignment:
  // the column records when control was FIRST proved, not most recently.
  //
  // A separate UPDATE rather than folding it into findOrCreateUser's INSERT,
  // and that is load-bearing: app_rw is granted UPDATE on this column and
  // deliberately NOT INSERT (migration 0015 / spec §2), so an INSERT carrying
  // it would be refused outright. See tests/app-user-grants.test.ts.
  await db.execute(sql`
    UPDATE app_user SET email_verified_at = coalesce(email_verified_at, now())
    WHERE id = ${userId}`)
  return { userId }
}

async function findOrCreateUser(email: string): Promise<string> {
  const localPart = email.split('@')[0]
  // DO NOTHING, not DO UPDATE. The old form assigned `email = excluded.email`
  // purely to make RETURNING fire on the conflict path, and that no-op
  // assignment costs an UPDATE privilege on `email` that app_rw deliberately
  // does not hold (migration 0015 / spec §2). Read the row back instead: the
  // conflict proves it exists, so the follow-up SELECT cannot lose a race.
  const inserted = await db.execute(sql`
    INSERT INTO app_user (email, display_name)
    VALUES (${email}, ${localPart})
    ON CONFLICT (email) DO NOTHING
    RETURNING id`)
  const created = inserted.rows[0] as { id: string } | undefined
  if (created) return created.id

  const found = await db.execute(sql`SELECT id FROM app_user WHERE email = ${email}`)
  const row = found.rows[0] as { id: string } | undefined
  if (!row) {
    // Unreachable unless the row was deleted between the two statements, and
    // app_rw has no DELETE grant on app_user. Loud rather than a null return:
    // the caller has already burned the magic-link token by this point, so a
    // silent null would spend a single-use credential for nothing and read to
    // the user as "that link is expired".
    throw new Error(`findOrCreateUser: app_user row for ${email} vanished between insert and read`)
  }
  return row.id
}
