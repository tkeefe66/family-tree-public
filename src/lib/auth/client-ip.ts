// X-Forwarded-For is client-supplied and trivially forged for every hop
// except the one appended by the proxy directly in front of this process —
// so we key the limiter on the rightmost entry, never the first. Real
// client-IP fidelity depends on the deployment proxy (Railway) actually
// appending (rather than passing through) that header; verified at deploy
// time. When the header is absent entirely we still key the limiter — on
// the literal 'noip' — rather than skip the IP check, so a client that
// omits the header isn't exempt from rate limiting.
// Takes Headers rather than Request so Server Components can use it too — they
// have headers(), not a Request. clientIp() delegates here so the rightmost-hop
// rule has exactly one implementation; two copies would eventually disagree
// about who a caller is, and the limiter would key on different buckets for the
// same visitor depending on which route they arrived through.
export function clientIpFromHeaders(headers: Headers): string {
  const fwd = headers.get('x-forwarded-for')
  if (!fwd) return 'noip'
  const hops = fwd.split(',').map((h) => h.trim()).filter(Boolean)
  return hops.length > 0 ? hops[hops.length - 1]! : 'noip'
}

export function clientIp(req: Request): string {
  return clientIpFromHeaders(req.headers)
}
