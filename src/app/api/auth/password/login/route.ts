import { cookies } from 'next/headers'
import { passwordLogin } from '@/lib/auth/current'
import { clientIp } from '@/lib/auth/client-ip'
import { createSession, sessionCookieOptions, SESSION_COOKIE } from '@/lib/auth/sessions'
import { RateLimitError } from '@/lib/rate-limit'

export async function POST(req: Request): Promise<Response> {
  let email = ''
  let password = ''
  try {
    const body = (await req.json()) as { email?: unknown; password?: unknown }
    if (typeof body.email === 'string') email = body.email
    if (typeof body.password === 'string') password = body.password
  } catch {
    return Response.json({ ok: false, error: 'Incorrect email or password.' }, { status: 401 })
  }

  try {
    const result = await passwordLogin(email, password, clientIp(req))
    if (!result) {
      return Response.json({ ok: false, error: 'Incorrect email or password.' }, { status: 401 })
    }

    const { token } = await createSession(result.userId)
    const cookieStore = await cookies()
    cookieStore.set(SESSION_COOKIE, token, sessionCookieOptions())

    return Response.json({ ok: true })
  } catch (err) {
    if (err instanceof RateLimitError) {
      return Response.json(
        { ok: false, error: 'Too many attempts. Please wait a bit and try again.' },
        { status: 429 },
      )
    }
    console.error('POST /api/auth/password/login: unexpected error', err)
    return Response.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }
}
