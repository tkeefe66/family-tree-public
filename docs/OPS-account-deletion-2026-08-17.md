# Account deletion: tkeefe66@icloud.com (2026-08-17)

`app_user` row `4cc598e2-d334-4f69-b1de-f908c82a4f27` — email `tkeefe66@icloud.com`,
display name `tkeefe66`, created 2026-08-10 — was deleted from production at the
owner's explicit request, along with its one live session.

This file exists because the deletion destroyed information that cannot be
recovered from the database, and `revision` is append-only by trigger *and* by
grant, so it cannot be annotated in place.

## Why it was deletable at all

Removal in this codebase is normally suppression or soft delete, never `DELETE`.
This was an exception, made knowingly. Four foreign keys reference `app_user`,
all `NO ACTION`, and every one was empty for this row:

| Referencing column | Rows |
|---|---|
| `membership.user_id` | 0 — the account was never in the tree |
| `invite.invited_by` | 0 |
| `invite.revoked_by` | 0 |
| `session.user_id` | 1 — deleted in the same transaction |

`story.author_user_id` was also 0. Each was re-asserted inside the transaction
rather than trusted from an earlier read.

## What was lost

`revision.changed_by` carries **no** foreign key, so it did not block the
delete — it simply now holds an id that resolves to nothing.
`attachChangedByNames` does `nameById.get(r.changedBy) ?? null`, and Activity
renders a null author as **"Unknown"** (`src/lib/actions/undo.ts:372`).

So these 17 Activity entries read "Unknown" permanently. They were all made by
`tkeefe66@icloud.com` — a second address belonging to the owner, not a
different person — during tree-building on 2026-08-11:

| revision id | table | record id | changed at (UTC) |
|---|---|---|---|
| `4c57cc13-5a8c-4f67-a027-eedbb6afe3c8` | person_name | `8a02ed43-a383-44e9-b2b6-5de268fcc837` | 2026-08-11T18:21:29.909Z |
| `b4e1b2ba-c664-4619-9738-cfe3dab7f0f5` | person | `8568d1a3-1f7e-4115-9344-09b83c327c75` | 2026-08-11T19:11:33.862Z |
| `b15eefbd-6621-41d1-ab0c-5c9d05448579` | person | `8568d1a3-1f7e-4115-9344-09b83c327c75` | 2026-08-11T19:11:33.862Z |
| `503d3c6b-2872-400c-a202-5fba9e2b0247` | person | `00261b7f-95d8-4766-b912-a286a2a0a993` | 2026-08-11T19:11:49.034Z |
| `1164531b-8250-4e65-8fa8-310730d19cef` | person | `00261b7f-95d8-4766-b912-a286a2a0a993` | 2026-08-11T19:11:49.034Z |
| `018a0642-255e-4e21-aac7-72348cdf2bcb` | family_union | `5b0129d7-4aa8-4fe2-a061-40bab9fcc160` | 2026-08-11T19:12:07.317Z |
| `5181bd69-733e-45e4-b9eb-324c0c33dae6` | person_name | `b725cc37-f826-415c-9e4e-4af25cdb937d` | 2026-08-11T19:12:56.809Z |
| `b63a6739-b643-4c87-a4ac-4edd107a0b37` | person | `7ece9ee8-a2d9-48bf-bb5b-32fa7e0c86cd` | 2026-08-11T19:32:37.109Z |
| `053b1664-c4b1-4f8e-a18f-d15e6494fab5` | person | `7ece9ee8-a2d9-48bf-bb5b-32fa7e0c86cd` | 2026-08-11T19:32:37.109Z |
| `4960493b-ffd0-43ee-8e2b-b841f1cfe7f6` | person | `76718195-516f-4d8e-8e5b-573ad11f73d7` | 2026-08-11T19:32:54.929Z |
| `4c54f342-351b-40f8-8e0a-3b7c36f77672` | person | `76718195-516f-4d8e-8e5b-573ad11f73d7` | 2026-08-11T19:32:54.929Z |
| `545d0de2-46e4-4623-aa88-94040cf813dd` | person_name | `d0c0453d-5f91-43cb-a666-741ab0bb1424` | 2026-08-11T19:33:48.911Z |
| `15db3bb0-4fc5-4d52-9707-7fd363340292` | person_name | `b5d2a03b-88d9-444e-843c-44ffcc33621e` | 2026-08-11T19:33:48.911Z |
| `ba5c7737-9439-453a-8268-da8b561ebf93` | person_name | `b5d2a03b-88d9-444e-843c-44ffcc33621e` | 2026-08-11T19:33:53.630Z |
| `de0de337-d10a-4e09-9d71-04b608a65d6f` | person_name | `d0c0453d-5f91-43cb-a666-741ab0bb1424` | 2026-08-11T19:33:53.630Z |
| `a3596562-7a97-42e5-a845-12cb8e30acb4` | person_name | `d0c0453d-5f91-43cb-a666-741ab0bb1424` | 2026-08-11T19:33:54.571Z |
| `1dd65d16-7e52-4de5-98d3-420ef7c83ca2` | person_name | `b5d2a03b-88d9-444e-843c-44ffcc33621e` | 2026-08-11T19:33:54.571Z |

Undo is unaffected — `_undoRevision` reads `before`/`after`, not the author.

## The general lesson

`revision.changed_by` having no foreign key means **any** future `app_user`
delete silently orphans that account's audit history rather than being refused
by the database. The four FKs above make deletion loud when a membership or an
invite exists; the audit trail is the one reference that stays quiet. If account
deletion ever becomes a routine operation rather than a one-off, that asymmetry
should be closed — either with an FK, or by copying the display name onto the
revision row at write time so it survives the author.

## Account state after

| email | display name | membership |
|---|---|---|
| `tkeefe66@gmail.com` | Tom Keefe | CURATOR, linked to Tom Keefe |
| `member-a@example.com` | Member A | MEMBER, linked to Member A |
| `member-b@example.com` | member-b | MEMBER, linked to Member B |
