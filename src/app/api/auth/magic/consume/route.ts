import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { consumeMagicLink } from '@/lib/auth/magic'
import {
  createSession, getSessionUser, sessionCookieOptions, SESSION_COOKIE,
} from '@/lib/auth/sessions'
import { recordConsentIfNeeded } from '@/lib/consent'
import { clientIp } from '@/lib/auth/client-ip'

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const token = url.searchParams.get('token')
  const cookieStore = await cookies()

  let result: { userId: string } | null = null
  if (token) {
    try {
      result = await consumeMagicLink(token)
    } catch (err) {
      console.error('GET /api/auth/magic/consume: unexpected error', err)
      result = null
    }
  }

  if (!result) {
    // A dead token is not the same thing as a dead visitor.
    //
    // Anything that fetches a URL out of an inbox — mail scanners, link
    // preview generators, browser prefetch — consumes the link before the
    // human clicks it. consumeMagicLink is a single-shot UPDATE (…AND
    // consumed_at IS NULL), so the second request through this route sees
    // nothing and used to send the visitor to an error page reading "that
    // link is expired or already used". Observed for real on 2026-08-18: the
    // first request signed the browser in and set the cookie, the second
    // rendered the error, and the person was told to start over while holding
    // a perfectly good session.
    //
    // So before blaming the link, ask whether this request is already
    // authenticated. If it is, the only honest thing to do is carry on to
    // /app. Nothing is granted here that the caller did not already have —
    // getSessionUser re-validates the cookie against the database (unrevoked,
    // unexpired) exactly as every other authenticated request does, and a
    // caller with no cookie or a stale one still lands on the error.
    const existing = cookieStore.get(SESSION_COOKIE)?.value
    if (existing && await getSessionUser(existing)) {
      redirect('/app')
    }
    redirect('/login?error=link')
  }

  // Consuming a link is where signup COMPLETES — the account exists from this
  // statement onward — so this is where the consent record belongs. It also
  // covers a returning user after a version bump, which is why the helper is
  // "IfNeeded" rather than a plain insert.
  try {
    await recordConsentIfNeeded(result.userId, clientIp(req))
  } catch (err) {
    // Its OWN error code, not the link's. These two failures need different
    // words because they need different actions: a dead link is fixed by
    // requesting another one, and a consent-write failure is not — the link
    // has already been consumed by the time we get here, so telling this
    // person to "request a new one" sends them around a loop that fails
    // identically every time, with the real cause visible only in this log
    // line. Distinguishing them costs one query parameter.
    console.error('GET /api/auth/magic/consume: consent record failed', err)
    redirect('/login?error=consent')
  }

  const { token: sessionToken } = await createSession(result.userId)
  cookieStore.set(SESSION_COOKIE, sessionToken, sessionCookieOptions())

  redirect('/app')
}
