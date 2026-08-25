# Production tenant reset — 2026-08-11

The Keefe Family tenant was emptied at the owner's request, to start the tree
over after a day of testing against production. Recorded because two of its
consequences are still visible in the app and would otherwise be puzzling.

## What was done

Hard delete, in one transaction, against `MIGRATIONS_DATABASE_URL` (owner
connection — the app role cannot do this, by design):

| Table | Rows removed |
|---|---|
| person | 15 |
| family_union | 9 |
| child_link | 4 |
| event | 15 |
| person_name | 19 |
| place | 9 |
| invite | 1 |
| membership | 1 |

Kept: **Tom Keefe** (`4535244f-4374-4ffd-ba2a-b6c1365a77ee`) with his name and
his birth event, and the `tkeefe66@gmail.com` membership linked to him.

The script guarded on the tenant's *name* as well as its id, refused to run if
the person to keep was not in that tenant, and checked its own post-conditions —
exactly one person and one member remaining — before committing.

Backup in place beforehand: `backups/nightly/2026-08-11.dump.enc`, taken at
07:00 that morning. It predates the same day's test additions, which were the
records being discarded.

## Two consequences still visible

**~60 revisions describe records that no longer exist.** As of 2026-08-11 the
Activity feed hides them: it checks whether each revision's record is still
there and lists only the ones that are. A *soft* delete keeps its row, so
ordinary removals are unaffected and stay undoable — this reaches only the
hard-deleted.

Hidden, not deleted, and the distinction was the point. Erasing the log to tidy
a screen would have meant disabling the append-only trigger on a live database
and trading the one guarantee an audit trail makes for a cosmetic win. The rows
are still on disk if anyone ever needs to prove what happened here, and the
change that hides them is a commit that can be reverted.

They are still listed at all because the `revision` table is append-only,
enforced by a trigger that refuses `DELETE` for everyone including the owner
(`drizzle/0001_rls.sql`). That is the entire guarantee an audit trail makes, and
it was left intact rather than disabled to tidy up. The first attempt at the
reset hit this trigger and rolled back cleanly, changing nothing.

**`tkeefe66@icloud.com` is no longer a member of this tree.** Its membership was
removed at the owner's direction; the `app_user` row was not, since an account
may belong to other tenants and this was one tree's business. Re-inviting it
from Invites restores access.

## Not kept in the repo

The reset script was run from a temporary file and deleted afterwards. A script
that empties a family tree should not sit in `scripts/` waiting to be run by
accident. The read-only inventory script used to review the tenant beforehand
was removed for the same reason — it printed every person's name and id.
