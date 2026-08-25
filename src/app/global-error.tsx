'use client' // Error boundaries must be Client Components

/**
 * Last resort: this catches a throw in the ROOT layout, which app/error.tsx
 * cannot (an error boundary does not wrap the layout in its own segment).
 *
 * It REPLACES the root layout when active, so per the Next 16 reference it must
 * render its own <html> and <body>, and it does not receive globals.css or the
 * design tokens. Every style here is therefore inline and deliberately plain —
 * importing the shared UI components would give a page that renders unstyled at
 * best. The reference also notes the built-in 500 and global-error render their
 * own document and follow the OS colour scheme rather than the app's theme,
 * which is why `color-scheme` is set explicitly rather than left to inherit
 * something that is not there.
 *
 * No metadata export: error boundaries are Client Components and
 * metadata/generateMetadata are unsupported in them. React's <title> is the
 * documented alternative.
 */
export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string }
}) {
  return (
    <html lang="en" style={{ colorScheme: 'light dark' }}>
      <body
        style={{
          fontFamily: 'system-ui, sans-serif',
          lineHeight: 1.5,
          margin: 0,
          padding: '3rem 1.5rem',
          maxWidth: '38rem',
        }}
      >
        <title>Something went wrong — Family Tree</title>
        <h1 style={{ fontSize: '1.25rem', marginBottom: '0.75rem' }}>
          Something went wrong
        </h1>
        <p style={{ margin: '0 0 1rem' }}>
          The app failed to start rendering. This is not something you can fix from
          here.
        </p>
        {error.digest && (
          <p style={{ margin: '0 0 1.5rem', opacity: 0.8 }}>
            Quote reference <code>{error.digest}</code> if you report it.
          </p>
        )}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages --
            A plain <a> on purpose, and the one place in this app where that is
            right. global-error means the ROOT LAYOUT failed to render, so the
            app shell around this page is the broken thing. next/link would do a
            client-side navigation inside that same broken runtime and recover
            nothing; a document request is the only real way back. The rule
            exists to preserve client-side navigation, which is exactly what is
            not wanted here. */}
        <a href="/">Reload</a>
      </body>
    </html>
  )
}
