import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

/**
 * Canonical-host redirect.
 *
 * The service answers on both web-production-ec45b.up.railway.app and
 * family-tree.tomkeefe.ai, but redirectUri() in @/lib/auth/google and the magic
 * link in @/lib/auth/magic are both built from a single BASE_URL. Sign-in
 * started on the non-canonical host wrote ft_oauth_state / ft_oauth_verifier as
 * host-only cookies there, then handed Google a callback on the OTHER host,
 * where those cookies do not exist — so the state check failed every time.
 * Forcing one origin is what makes the cookie jar single.
 *
 * No `config.matcher` on purpose. A matcher would be a second definition of
 * "which requests are canonical", and any request that slipped through it keeps
 * the two-host split alive — including the /api/auth/google/callback hit that is
 * the whole point, and Server Function POSTs, which the docs warn a matcher can
 * silently drop. The docs' caution about matcher-less proxies is about auth
 * logic blocking CSS and images; that does not apply here: on the canonical host
 * every asset falls straight through to NextResponse.next(), and on the wrong
 * host an asset *should* be redirected along with everything else. The cost is
 * one env read and one host comparison per request.
 */
export function proxy(request: NextRequest): NextResponse {
  const configured = process.env.BASE_URL
  if (!configured) return NextResponse.next() // dev and the test suite run single-origin

  let canonical: URL
  try {
    canonical = new URL(configured)
  } catch {
    // A malformed BASE_URL is a deploy-config problem, not a reason to break
    // every request with a 500 — serve the request from whatever host it arrived on.
    return NextResponse.next()
  }

  // NOT request.nextUrl.host — that reports the address the server is BOUND to
  // (localhost:8080 behind Railway), never the hostname the user typed, so
  // comparing it would redirect every request to itself in an infinite loop.
  // Verified against the production build: nextUrl.host was "localhost:3006"
  // while the Host header correctly said family-tree.tomkeefe.ai.
  //
  // Both headers are client-controllable, but nothing here trusts their VALUE:
  // they only answer "may this request be served as-is?", and the redirect target
  // below is always rebuilt from BASE_URL. A spoofed header can at most skip a
  // redirect for the spoofer; it can never point another user somewhere else.
  const forwardedHost = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  if (forwardedHost === canonical.host) return NextResponse.next()

  // Path and query must survive verbatim: the OAuth callback carries ?code=&state=,
  // and magic-link consumption carries ?token=.
  const target = new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, canonical)
  // 307, not 308: a permanent redirect would be cached by browsers against the
  // Railway host forever, which is unrecoverable if the custom domain ever moves.
  return NextResponse.redirect(target, 307)
}
