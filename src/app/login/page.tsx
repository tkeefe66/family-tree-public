import styles from './login.module.css'
import { LoginForm } from './LoginForm'
import { PasswordForm } from './PasswordForm'

const ERROR_MESSAGES: Record<string, string> = {
  link: 'That link is expired or already used — request a new one.',
  google: 'Google sign-in failed — try again or use email.',
  // Deliberately does NOT say "request a new one". By the time consent fails
  // the sign-in link has already been consumed, so a fresh link would fail the
  // same way — the advice that fits `link` is actively wrong here. See the
  // comment in api/auth/magic/consume/route.ts.
  consent: 'We could not record your agreement to the terms, so you were not signed in. Please try again in a moment.',
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>
}) {
  const { error } = await searchParams
  const errorMessage = error ? ERROR_MESSAGES[error] : undefined

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <h1 className={styles.title}>Family Tree</h1>
        {errorMessage && <p className={styles.pageError}>{errorMessage}</p>}
        <LoginForm />
        <div className={styles.divider}>
          <span>or</span>
        </div>
        <a className={styles.googleButton} href="/api/auth/google">
          Continue with Google
        </a>
        <details className={styles.details}>
          <summary>Sign in with a password instead</summary>
          <PasswordForm />
        </details>
      </div>
    </main>
  )
}
