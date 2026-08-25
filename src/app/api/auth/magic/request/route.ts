import { requestMagicLink } from '@/lib/auth/magic'
import { clientIp } from '@/lib/auth/client-ip'
import { RateLimitError } from '@/lib/rate-limit'

export async function POST(req: Request): Promise<Response> {
  let email = ''
  try {
    const body = (await req.json()) as { email?: unknown }
    if (typeof body.email === 'string') email = body.email
  } catch {
    // malformed JSON — fall through; response is identical either way (no enumeration)
  }

  if (email) {
    try {
      await requestMagicLink(email, clientIp(req))
    } catch (err) {
      if (err instanceof RateLimitError) {
        return Response.json(
          { ok: false, error: 'Too many requests. Please wait a bit and try again.' },
          { status: 429 },
        )
      }
      console.error('POST /api/auth/magic/request: unexpected error', err)
      return Response.json(
        { ok: false, error: 'Something went wrong. Please try again.' },
        { status: 500 },
      )
    }
  }

  return Response.json({ ok: true })
}
