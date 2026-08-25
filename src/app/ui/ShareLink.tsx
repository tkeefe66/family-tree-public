'use client'

import { useId, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from './Button'
import styles from './ShareLink.module.css'

type ShareLinkProps = {
  link: string
  /** Sentence that precedes the link in a text or email the sender composes.
   *  Never rendered on screen — the visible copy around this component says
   *  the same thing in its own words. */
  message: string
  /** Subject line for the mailto: draft. */
  subject: string
  /** Control tier for Copy/Share — 'submit' (48px) when this is the page's
   *  own primary next step (InviteForm, after the link is made), 'inline'
   *  (40px) when it sits inside a dialog (NewLinkButton's reissue modal).
   *  Defaults to 'submit', InviteForm's context. */
  size?: 'submit' | 'inline'
}

// Whether this device has a share sheet cannot be read during render: it is a
// client-only fact, and branching on it while rendering produces markup the
// hydration pass disagrees with. useSyncExternalStore is how React asks that
// question honestly — false on the server and on the hydrating pass, the real
// answer immediately after. Nothing here ever changes mid-session, so the
// subscribe callback has nothing to subscribe to; it is module-level only so
// its identity is stable across renders.
const neverChanges = () => () => {}
const hasShareSheet = () => typeof navigator.share === 'function'
const noShareSheetOnServer = () => false

// Deliberately no auto-copy on mount and no "copied to clipboard" toast that
// disappears: the link is shown exactly once (only sha256(token) is stored, so
// there is nothing to re-render it from later), and a reader who missed a
// vanishing confirmation has no way to check whether the copy worked.
//
// `sms:?&body=` rather than `sms:?body=` or `sms:&body=`: iOS parses the
// former, Android the latter, and the `?&` spelling is the one both accept.
export function ShareLink({ link, message, subject, size = 'submit' }: ShareLinkProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const canShare = useSyncExternalStore(neverChanges, hasShareSheet, noShareSheetOnServer)
  // Generated, not hardcoded: /invites renders one of these per live row, so a
  // literal id would repeat and every label would point at the first field.
  const inputId = useId()

  const body = `${message}\n\n${link}`

  async function copy() {
    setCopyFailed(false)
    try {
      // clipboard.writeText needs a secure context; over plain http on a LAN
      // address it is simply absent. Selecting the field is the fallback that
      // still leaves the reader one keystroke from having the link.
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      inputRef.current?.select()
      setCopyFailed(true)
    }
  }

  async function share() {
    try {
      await navigator.share({ title: subject, text: message, url: link })
    } catch {
      // Includes the reader simply dismissing the share sheet, which is not an
      // error worth reporting. The link is still on screen either way.
    }
  }

  return (
    <div className={styles.panel}>
      <label className={styles.label} htmlFor={inputId}>
        Their invite link
      </label>
      {/* Focus selects the whole value, then scrolls back to the start:
          selecting alone leaves a long URL scrolled to its end, and inside a
          dialog — where this field takes focus automatically — that showed the
          reader a bare token with no sign of what it belonged to. */}
      <input
        id={inputId}
        ref={inputRef}
        className={styles.value}
        type="text"
        value={link}
        readOnly
        onFocus={(e) => {
          e.currentTarget.select()
          e.currentTarget.scrollLeft = 0
        }}
      />

      <div className={styles.actions}>
        <Button type="button" variant="primary" size={size} onClick={copy}>
          {copied ? 'Copied' : 'Copy link'}
        </Button>
        <a className={`${styles.action} ${styles[size]}`} href={`sms:?&body=${encodeURIComponent(body)}`}>
          Text it
        </a>
        <a
          className={`${styles.action} ${styles[size]}`}
          href={`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}
        >
          Email it
        </a>
        {canShare && (
          <Button type="button" variant="quiet" size={size} onClick={share}>
            Share…
          </Button>
        )}
      </div>

      {copyFailed && (
        <p className={styles.note} role="alert">
          This browser would not let the page copy for you — the link above is selected, so
          copy it yourself.
        </p>
      )}
    </div>
  )
}
