'use client'

import { useActionState } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { ShareLink } from '@/app/ui/ShareLink'
import { submitInvite, type InviteFormState } from './actions'
import formStyles from '../../../../../../authed.module.css'
import styles from './InviteForm.module.css'

const initialState: InviteFormState = { error: null, link: null }

// personId rides as a hidden field rather than a closure over a prop: closure
// variables captured by an inline action are encrypted and shipped to the
// client anyway, and either way the server re-verifies the id through a
// tenant-scoped read (_sendInvite) before it touches anything.
export function InviteForm({
  slug, personId, personName, tenantName, inviterName, allowOpenLink,
}: {
  /** The tree this island writes into. Bound onto the Server Action below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  personId: string
  personName: string
  tenantName: string
  inviterName: string
  /** Whether this tenant may mint an addressless (open, bearer-token) link —
   *  D24 in docs/DEFERRALS-single-user.md. False on every tenant created
   *  after 2026-08-23. When false, the email field stays required even for
   *  the "link" button — the address-bound link path (D22) is unaffected. */
  allowOpenLink: boolean
}) {
  const [state, formAction, pending] = useActionState(submitInvite.bind(null, slug), initialState)

  // The form is replaced rather than sat beneath the link, because the invite
  // has already been created: leaving a live "Send invite" button under it
  // invites a second one for the same address, which _sendInvite would refuse
  // with "already been invited — revoke it first" and read as a bug.
  if (state.link) {
    return (
      <div className={styles.done}>
        <p className={styles.heading}>Invite created for {personName}.</p>
        <ShareLink
          link={state.link}
          subject={`Join the ${tenantName} family tree`}
          message={`${inviterName} added you to the ${tenantName} family tree as ${personName}. Open this link to join:`}
        />
        <p className={styles.warning}>
          <strong>This is the only time this link is shown.</strong> It is not stored, so it
          cannot be shown again — if you lose it, the Invites page can cancel this one and
          make you a new link.
        </p>
        <p className={styles.warning}>
          Anyone who opens it joins as {personName}. Send it only to a number or address you
          have confirmed is theirs — unlike an emailed invite, nothing here checks that it
          reached the right person.
        </p>
      </div>
    )
  }

  return (
    <form action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={personId} />
      <Field
        label="Their email address"
        error={state.error ?? undefined}
        hint={allowOpenLink
          ? 'Required to email the invite. Leave it blank for a link — whoever opens it signs in with their own address, and that becomes their account.'
          : 'Required for every invite on this tree, including a link you send yourself.'}
      >
        <input name="email" type="email" autoComplete="email" inputMode="email" required />
      </Field>
      {/* Both are submit buttons on one form, distinguished by value. The
          email one is first so it is what Enter in the email field triggers,
          and it stays the primary: it is the path where delivery to the
          invited address is itself the proof of who is opening the link. */}
      <div className={styles.choices}>
        <Button type="submit" name="deliver" value="email" variant="primary" disabled={pending}>
          {pending ? 'Working…' : 'Email them the invite'}
        </Button>
        {/* formNoValidate is what makes "just give me the link" mean it. The
            email input keeps `required` so the email button still gets the
            browser's own check, but both buttons post THIS form — so without
            this attribute the link path is blocked by a constraint that does
            not apply to it, which is exactly how it read: a button that
            demanded the thing it promised you would not need. */}
        <Button
          type="submit" name="deliver" value="link" variant="quiet"
          formNoValidate={allowOpenLink} disabled={pending}
        >
          {pending ? 'Working…' : 'Just give me the link'}
        </Button>
      </div>
    </form>
  )
}
