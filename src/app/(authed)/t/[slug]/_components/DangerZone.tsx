'use client'

import { useState } from 'react'
import { Button } from '@/app/ui/Button'
import { TakedownDialog } from './TakedownDialog'
import formStyles from '../../../authed.module.css'

// Opens the one modal that holds both removal reasons (TakedownDialog).
// Nothing here is destroyed either way — soft delete only (global
// constraint):
//  - "A duplicate, or a mistake" runs the ordinary soft delete, undoable
//    from Activity — by a CURATOR only, since undo became curator-only on
//    2026-08-18 (D2). It used to say "from any member's Activity view";
//    that stopped being true the same day this comment was corrected.
//  - "They asked to be removed" is CURATOR-only and additionally suppresses
//    this person's contacts and revokes any account access. A MEMBER never
//    sees that option — `role` is what gates it, both here and (redundantly,
//    on purpose) on the server, which refuses it regardless of what this
//    component renders.
export function DangerZone({
  slug, personId, displayName, role, label = 'Remove this person',
}: {
  /** The tree this island writes into. Bound onto the Server Actions below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  personId: string
  displayName: string
  /** Mounted on person/[id]/page.tsx and person/[id]/details/page.tsx, both
   *  of which already resolve the viewer's membership — passed down rather
   *  than re-derived here, since a client component cannot read it itself. */
  role: 'CURATOR' | 'MEMBER'
  /** The person page mirrors its neighbour "Invite to the tree"; the details
   *  page, where the surrounding copy is already about this person, does not
   *  need the words repeated. */
  label?: string
}) {
  const [open, setOpen] = useState(false)

  return (
    <div className={formStyles.form}>
      {/* Tier 2 (40px, outline) — a card's action row, not a screen's primary
          next step, per turn 4a's control guide: "Remove from the tree" and
          "Remove access" both render as outline danger, never filled, once
          they sit beside other actions rather than alone on a confirm
          screen. TakedownDialog's own in-dialog "Remove" stays filled
          (tier 1, default size) — that IS the dedicated confirm action. */}
      <Button type="button" variant="danger" size="inline" onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && (
        <TakedownDialog
          slug={slug}
          personId={personId}
          displayName={displayName}
          role={role}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}
