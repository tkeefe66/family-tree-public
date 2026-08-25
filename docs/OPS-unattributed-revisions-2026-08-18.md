# Twenty unattributed revisions (2026-08-18)

Production holds **20 `revision` rows with `changed_by IS NULL`**, written on
2026-08-18 at 03:59:12.654Z (10 rows) and 04:06:04.866Z (10 rows). The Activity
page renders them as authored by **"Unknown"**, permanently — `revision` is
append-only by trigger *and* by grant, so they cannot be annotated in place.
This file is the annotation.

**They are not a security incident and not an app defect.** They are the
recorded output of two ops scripts that were run deliberately and did not
identify themselves.

## Why this file exists

`docs/OPS-account-deletion-2026-08-17.md` explains 17 *other* "Unknown" entries
— those carry the id of a deleted `app_user` (`4cc598e2…`) and resolve to
nothing. The 20 described here are a **different population with a different
cause**: they carry no id at all. Anyone reading the Activity page sees one
undifferentiated wall of "Unknown" and will re-derive this distinction unless it
is written down.

Split by author, production's `revision` table is:

| `changed_by` | Rows | Window | Cause |
|---|---|---|---|
| `d91d6261…` (tkeefe66@gmail.com) | 50 | 08-07 → 08-17 | Normal app use |
| `4cc598e2…` (deleted account) | 17 | 08-11 | `OPS-account-deletion-2026-08-17.md` |
| **NULL** | **20** | **08-18** | **This file** |

Reproduce with:

```sql
SELECT r.changed_by, (u.id IS NOT NULL) AS resolves, COUNT(*), MIN(r.changed_at), MAX(r.changed_at)
FROM revision r LEFT JOIN app_user u ON u.id = r.changed_by
GROUP BY r.changed_by, u.id ORDER BY MAX(r.changed_at) DESC;
```

## What actually happened

Both batches share a single `changed_at` to the millisecond, which is the tell:
`now()` is fixed for the life of a transaction, so ten identical timestamps mean
one transaction, not ten clicks. Two transactions, two scripts.

**03:59:12 — `scripts/merge-keefe-prod.ts`.** The Ancestry merge. Its revisions
are `person_name` edits: a surname typo correction, a middle-name addition, and a
run of `is_preferred` demotions with one promotion — the signature of
`setPreferred` clearing siblings.

**04:06:04 — `scripts/fix-keefe-prod.ts`.** The two corrections that script's own
header describes: two people's birthdays moved to the Ancestry years
(the superseded `event` rows soft-deleted, visible here as
`event.deleted_at: null → …`), and one person's display name flipped back
to a nickname.

Every edit is intentional, matches a documented decision, and is exactly what
those scripts say they do. Nothing unexplained was written to the tree.

## The defect, which is real but narrow

Every mutating repo method takes an **optional** actor:

```ts
async update(tx: TenantTx, id: string, patch: PersonNamePatch, actor?: string)
async softDelete(tx: TenantTx, id: string, actor?: string)
async setPreferred(tx: TenantTx, nameId: string, actor?: string)
```

`recordRevisions` then writes `changedBy: actor`, and `revision.changed_by` is
`uuid('changed_by')` with **no `.notNull()`**. So omitting the argument is legal
TypeScript, legal SQL, and silently produces an unattributed audit row.

Five call sites omit it, all in scripts, none in the app:

| Site | Call |
|---|---|
| `scripts/fix-keefe-prod.ts:90` | `eventRepo.softDelete(tx, drop.id)` |
| `scripts/fix-keefe-prod.ts:105` | `nameRepo.setPreferred(tx, joey.id)` |
| `scripts/merge-keefe-prod.ts:197` | `nameRepo.setPreferred(tx, exact.id)` |
| `scripts/merge-keefe-prod.ts:214` | `nameRepo.update(tx, nearly.id, want)` |
| `scripts/merge-keefe-prod.ts:215` | `nameRepo.setPreferred(tx, nearly.id)` |

**The application layer is clean, and this was checked rather than assumed.**
Every `nameRepo.add` / `eventRepo.create` / `*.update` / `*.softDelete` call in
`src/lib/actions/` passes `ctx.user.id` or `createdBy: ctx.user.id` — verified
2026-08-18 at commit `aef1407`. No user-reachable path can produce a NULL
author. Re-check with:

```bash
grep -rn "Repo\.\(update\|softDelete\|setPreferred\)(" src/lib/actions/
```

Note the two `create` paths derive their actor differently —
`clearPreferredNames(…, input.createdBy ?? undefined)` in `names.ts:53` and the
matching line in `events.ts:81`. Those inherit the same hazard: a create input
without `createdBy` demotes siblings anonymously. The app always supplies it.

## What was NOT done, and why

The 20 rows are **not repairable**. `revision` is append-only, `app_rw` holds
`INSERT, SELECT` only, and there is no correct value to write anyway — no
`app_user` row represents "a script". Attributing them to the owner after the
fact would fabricate a datum in an append-only record, which is the same mistake
`recordConsentIfNeeded` avoids by writing `null` rather than the literal
`'noip'`.

So the Activity page will read "Unknown" for these 20 forever, and this file is
the only thing that says why.

## The standing recommendation

Making `actor` **required** on the 14 mutating repo methods would turn this
class of bug into a compile error, in scripts and app code alike. Measured cost
at `aef1407`: **86 call sites — 17 in `src/`, 64 in `tests/`, 5 in `scripts/`.**

That is real but far from prohibitive — for scale, the `withTenant` membership
proposal in `docs/FOLLOWUPS-held-decisions.md` §1 stalled at 706 test call
sites, and this is a twelfth of that. It is recorded here as a decision rather
than taken, because it is a cross-cutting refactor whose value is preventing a
recurrence in ops scripts, and the scripts that caused this one have already
served their purpose.

**Whoever writes the next production data script owns this.** The cheap
interim discipline: pass an actor at every repo call, and if there is no human
to name, stop and decide what the audit trail should say *before* running
`--apply` — not after, when it is append-only and the answer is "Unknown".

---

## Taken, 2026-08-18 — the recommendation above is now the code

The refactor described in "The standing recommendation" was done the same day.
This section records what it actually changed, because the measured scope above
was right about the shape and short by three things.

**What is enforced now.** `actor` is required on all 14 mutating repo methods,
`changedBy` is required on `recordRevisions`, and `createdBy` is required on
every `*Create` type. Omitting any of them is a compile error. `src/lib/db/repos/actor.ts`
holds the type and the reasoning; `tests/revision-author.test.ts` holds the
runtime proof and a source guard against a silent revert.

**Three things this file's scope estimate missed**, each found by the compiler
rather than by re-reading:

1. **`recordRevisions` itself took `changedBy?: string`**, and
   `scripts/fix-keefe-prod.ts:84` called it **directly**, bypassing the repos.
   Fixing only the 14 repo signatures would have left that site anonymous —
   and it is one of the two sites that wrote the twenty rows.
2. **`contactRepo.add` takes `addedBy?: string`, not `actor?: string`**, so the
   `grep "actor?: string"` this file recommends does not see it. It feeds both
   `added_by` and `created_by`.
3. **`PlaceCreate` and `SourceCreate` also had optional `createdBy`.** They
   write no revisions, so they are outside this file's subject, but leaving two
   of eight create types optional would have recreated the same "the grep found
   most of it" failure. All eight are required now.

**The application layer was clean, and the compiler said so.** Of ~200
call-site errors the change produced, **zero were in `src/lib/actions/`**. The
claim in "The defect, which is real but narrow" above was verified by grep on
2026-08-18; it is now verified by type checking, which is a stronger check than
the one that made it.

**What a script records, decided by the owner 2026-08-18.** `changed_by` is the
real `app_user` id of the operator running the script, and the revision also
carries `reason: 'script:<name>'`. Both halves matter: the id alone shows the
owner apparently hand-editing forty rows inside one millisecond, and the reason
alone leaves `changed_by` NULL, which is this file's subject. A synthetic "a
script" `app_user` was considered and rejected — it puts a row in `app_user`
nobody can sign in as, and discards which human ran it.

The operator comes from `OPS_ACTOR_EMAIL`, resolved against `app_user` by
`scripts/script-actor.ts`. **There is no default**, and there deliberately is
not: a default is how this happened the first time. An unset or unknown address
throws *before* the transaction opens — the only moment it can still be fixed,
since afterwards the row is append-only and the answer is "Unknown".

```
OPS_ACTOR_EMAIL=you@example.com railway run --service web \
  npx tsx scripts/merge-keefe-prod.ts --apply
```

**No migration, and there never can be one.** `revision.changed_by` stays
nullable in Postgres. `ALTER TABLE … SET NOT NULL` validates the rows already
present, twenty of them are NULL, and `revision` is append-only by trigger AND
by grant so they cannot be repaired first. That door is closed permanently. Do
not open a ticket for it; the enforcement is TypeScript's and only TypeScript's.

**One behaviour changed, in tests only.** A soft delete now writes a third
revision row for `deleted_by`. It is not a new write — `softDelete` has always
set `deleted_by = actor` — but with `actor` no longer able to be undefined the
column actually moves (`null` -> the actor's id) instead of being dropped by
recordRevisions as a no-op. Every app-layer soft delete already passed an actor,
so production behaviour is unchanged; one test expectation
(`tests/repos-revisions.test.ts`) had been pinning the unattributed shape.

**The twenty rows are still twenty rows.** Nothing here repairs them. They
remain "Unknown" in Activity, and the sections above remain the only record of
what they were.
