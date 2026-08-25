import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { revokeSession, SESSION_COOKIE } from '@/lib/auth/sessions'

export async function POST(): Promise<Response> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value

  if (token) {
    try {
      await revokeSession(token)
    } catch (err) {
      // Server-side revoke failed (e.g. a transient DB error). We deliberately
      // still clear the cookie and redirect below rather than error out: the
      // client-side cookie is deleted regardless, which ends this browser's
      // session immediately (defense in depth) even though the session row
      // itself may not have been marked revoked server-side.
      console.error('signout: session revoke failed', err)
    }
  }

  cookieStore.delete(SESSION_COOKIE)
  redirect('/login')
}
