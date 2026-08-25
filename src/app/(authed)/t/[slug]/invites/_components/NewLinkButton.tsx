'use client'

import { useActionState, useEffect, useId, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/app/ui/Button'
import { ShareLink } from '@/app/ui/ShareLink'
import { submitReissue, type ReissueFormState } from './actions'
import styles from './NewLinkButton.module.css'

const initialState: ReissueFormState = { error: null, link: null }

// Only ever handed ids and display names — never a ListedInvite, which is
// `Invite & {...}` and carries tokenHash. Same rule as RevokeButton: anything
// reachable from the rendered tree is serialized into the RSC payload.
//
// The link appears in a modal rather than in the table cell it was triggered
// from. Two reasons, both found by looking at it: the share panel is wider
// than the cell and got clipped by the table's own horizontal scroller, and
// the row's Cancel button ended up sitting directly under a link that had just
// been issued, reading as an offer to cancel that.
export function NewLinkButton({
  slug, inviteId, personName, tenantName, inviterName,
}: {
  /** The tree this island writes into. Bound onto the Server Action below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  inviteId: string
  personName: string
  tenantName: string
  inviterName: string
}) {
  const [state, formAction, pending] = useActionState(submitReissue.bind(null, slug), initialState)
  const [dismissed, setDismissed] = useState(false)
  const router = useRouter()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const headingId = useId()

  // showModal() is a DOM call, not a state update: it is what makes the dialog
  // modal, move focus into itself and respond to Escape, none of which the
  // `open` attribute alone does. `dismissed` is what stops it reopening if the
  // component re-renders after the reader has closed it.
  useEffect(() => {
    if (state.link && !dismissed) dialogRef.current?.showModal()
  }, [state.link, dismissed])

  // onClose covers Escape and the backdrop as well as the Done button, so the
  // refresh happens however the reader leaves. It is deliberately here rather
  // than in submitReissue: the reissue already revoked this invite and created
  // another, and re-rendering the route is what replaces this row — including
  // unmounting this component and the only copy of the link with it.
  function handleClose() {
    setDismissed(true)
    router.refresh()
  }

  return (
    <>
      <form action={formAction} className={styles.form}>
        <input type="hidden" name="inviteId" value={inviteId} />
        <Button type="submit" variant="quiet" size="inline" disabled={pending}>
          {pending ? 'Working…' : 'New link'}
        </Button>
        {state.error && (
          <p className={styles.error} role="alert">
            {state.error}
          </p>
        )}
      </form>

      {state.link && !dismissed && (
        <dialog
          ref={dialogRef}
          className={styles.dialog}
          onClose={handleClose}
          aria-labelledby={headingId}
        >
          <h2 id={headingId} className={styles.heading}>
            New link for {personName}
          </h2>
          <ShareLink
            link={state.link}
            subject={`Join the ${tenantName} family tree`}
            message={`${inviterName} added you to the ${tenantName} family tree as ${personName}. Open this link to join:`}
            size="inline"
          />
          <p className={styles.note}>
            The previous link for {personName} has stopped working. This one is shown once and
            is not stored, so closing this hides it for good — you can always make another.
          </p>
          <p className={styles.note}>
            Anyone who opens it joins as {personName}. Send it only to a number or address you
            have confirmed is theirs.
          </p>
          <Button type="button" variant="primary" onClick={() => dialogRef.current?.close()}>
            Done
          </Button>
        </dialog>
      )}
    </>
  )
}
