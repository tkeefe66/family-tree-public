import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth/current'
import { revokeAllSessions, SESSION_COOKIE } from '@/lib/auth/sessions'

export async function POST(): Promise<Response> {
  const user = await getCurrentUser()

  if (user) {
    try {
      await revokeAllSessions(user.id)
    } catch (err) {
      // Same defense-in-depth rationale as /api/auth/signout: clear this
      // browser's cookie and redirect regardless of whether the DB-side
      // revoke succeeded.
      console.error('signout-all: revokeAllSessions failed', err)
    }
  }

  const cookieStore = await cookies()
  cookieStore.delete(SESSION_COOKIE)
  redirect('/login')
}
