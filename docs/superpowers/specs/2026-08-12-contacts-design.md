# Contacts and social profiles — design

**This is Plan B**, deferred out of the person-profile work on 2026-08-07 with the
reason recorded in `2026-08-07-person-profile-design.md`: contact details "carry
real personal data about living relatives and deserve their own review cycle."
This is that cycle.

---

## The complaint

A family tree whose whole purpose is keeping relatives in touch has nowhere to
record how to reach any of them. The plumbing to do it safely has existed since
phase 0 and has never been reachable from a browser.

## What already exists

Far more than the phase status suggested. None of this needs to be built:

- **`contact_method`** — `type`, `value_encrypted`, `value_hash`, `is_primary`,
  `verified_at`, `visibility`, `export_opt_out`, `suppressed_at`,
  `suppressed_by`, `added_by`, audit columns, RLS via `DOMAIN_TABLES`.
- **`src/lib/crypto/contact-crypto.ts`** — AES-256-GCM with the encryption key
  and the hash key each HKDF-derived from `CONTACT_ENCRYPTION_KEY` under separate
  labels, so the searchable hash cannot be turned back into the value. Phone
  normalization to E.164 via `libphonenumber-js`.
- **`src/lib/db/repos/contacts.ts`** — `add`, `update`, `reveal`,
  `listForPerson`. `update` records a revision of the **hash only**, with
  `redact: true`.
- **Undo** — `undo.ts` maps `contact_method` in its table registry.
- **GEDCOM** — `gedcom/snapshot.ts` states it "deliberately never touches
  contact_method," so export cannot leak contacts today.
- **A backup guarantee** — `tests/dump-redaction.test.ts` asserts no plaintext
  phone or email appears in a `pg_dump`, and `restore-drill.ts` decrypts one
  `contact_method` row per drill to prove the encryption survives a restore.

What is missing is the actions layer, the UI, three enum values, and any
enforcement of the `visibility` column — `listForPerson` filters on
`suppressed_at` alone and returns every row to whoever asks.

## Decisions taken

| Decision | Choice |
|---|---|
| Types this pass | `EMAIL` (exists) plus `LINKEDIN`, `FACEBOOK`, `INSTAGRAM` |
| Visibility | All three of `MEMBERS` / `CURATORS` / `SELF`, enforced now |
| Display | Masked by default; reveal is an action, and the access is recorded |
| Who may write | Curators on anyone; a member on their own linked person only |
| Where reveals are recorded | A new append-only `contact_access` table |

**Amended 2026-08-13 — phone and address DO ship in the UI.**

This section originally read: "Phone and address are deliberately not shipped.
Their enum values already exist, so they remain writable from a script and
unreachable from the UI — a home address for a living relative is the most
sensitive thing this schema can hold, and it should not arrive in the same
release as the permission model that is supposed to protect it."

The final whole-branch review found the shipped UI offered all seven types
anyway, via a `CONTACT_TYPE_ORDER` constant that appears nowhere in the plan.
Presented with the choice — narrow the picker back, or ship the wider set
deliberately — the repo owner chose to ship phone and address, and to amend
this spec rather than have the code contradict it.

So all seven `contact_type` values are reachable from the add-contact form. The
original concern is not withdrawn, only overruled: an address is still the most
sensitive thing this schema holds, and it now arrives in the same release as
the permission model protecting it. What that buys is that the permission model
is no longer theoretical for the type that needs it most — `SELF` visibility,
the SQL-enforced read filter, and the `contact_access` log all apply to an
address exactly as they do to an email.

What it costs is recorded honestly in `docs/GATE-contacts.md`: `ADDRESS` and
both phone types have no normalization beyond `trim()`, so two spellings of one
address are two rows the dedupe index cannot reconcile; and every non-email,
non-social type masks to a bare `•••`, so a person with several addresses sees
identical mask text on every row and must reveal to tell them apart. Neither is
a defect introduced by this decision — both are consequences of it, and both
are open.

---

## 1. Types and the migration

One migration, pure DDL:

```sql
ALTER TYPE "contact_type" ADD VALUE 'LINKEDIN';
ALTER TYPE "contact_type" ADD VALUE 'FACEBOOK';
ALTER TYPE "contact_type" ADD VALUE 'INSTAGRAM';
```

Two hazards, both carried from earlier work in this repo:

**No data step in this migration.** Postgres will not let a value added by
`ALTER TYPE … ADD VALUE` be *used* in the same transaction, and drizzle runs each
migration in one. Anything that writes a row of a new type belongs in a later
migration or in application code.

**Append in the same order everywhere.** `GATE-person-profile.md` records that
the live `sex_at_birth` order and the order declared in `schema.ts` have already
drifted apart, harmless until someone runs `drizzle-kit push` or `introspect`,
at which point a reviewer confirmed it emits `DROP TYPE` plus a full `person`
rewrite. The three values go on the end of `contactTypeEnum` in `schema.ts` in
exactly this order, and the migration file carries the same warning comment as
`drizzle/0007_gender_values.sql`.

## 2. Normalization and dedupe

`normalize()` handles phone and email and falls through to a bare `trim()` for
everything else. Left alone, `linkedin.com/in/ada`, `www.linkedin.com/in/ada/`
and `@ada` become three rows with three different hashes — and since
`contact_tenant_hash_idx` indexes `value_hash`, **normalization is the dedupe
rule**, not a cosmetic detail.

Each social type normalizes to a canonical profile URL built from an extracted
handle, accepting a bare handle, an `@handle`, or any URL form of the profile.
Input from which no handle can be extracted is rejected — not stored verbatim —
with a message that names what failed and what to type instead, per the error
handling standard in the global instructions.

The extractor is a pure function with its own tests, separate from the repo, so
the table of accepted input forms is readable in one place.

## 3. Reading — visibility enforced in the query

`listForPerson` takes a **required** viewer argument:

```ts
type Viewer = { role: 'CURATOR' | 'MEMBER'; personId: string | null }
```

Required, not optional, so a caller cannot omit it and silently receive an
unfiltered list. The predicate:

```
person_id = $person AND suppressed_at IS NULL AND (
     visibility = 'MEMBERS'
  OR (visibility = 'CURATORS' AND $viewerIsCurator)
  OR person_id = $viewerPersonId            -- the owner sees all of their own
)
```

**A curator does not automatically see `SELF` contacts.** If they did, `SELF`
would mean nothing — three levels where the top one reads everything is two
levels. The consequence is deliberate and must be handled rather than patched
around: a curator can suppress a `SELF` contact they are not permitted to read,
and the reveal action must refuse it for them too.

The owner of a person record sees every contact on it at all three levels.

Filtering happens in SQL. A guard test in the shape of
`tests/import-boundary.test.ts` asserts no file under `src/app/` imports
`contactMethod` directly, so a future page cannot assemble its own unfiltered
read — that test includes the same "sanity check: the guard regex actually
matches" case the existing one has, so it cannot rot into a tautology.

## 4. Revealing — masked by default, and recorded

The panel renders a mask derived from the type (`j•••@gmail.com`,
`linkedin.com/in/a•••`) with no plaintext in the server-rendered HTML. A Server
Action reveals one row: it re-checks the viewer against §3, calls
`contactRepo.reveal`, writes a `contact_access` row, and returns the value to
that one client.

Reveal is an action and never a URL. The tab shell navigates by `?tab=`, and a
plaintext email address in a query string would land in browser history, the
Railway HTTP logs, and any proxy in between.

The access record goes in a new table rather than in `revision`, because a read
is not a field change: `revision` is `field`/`old_value`/`new_value` and is
consumed by both the Activity feed and `undo.ts`, so reveal rows there would have
to be excluded from two consumers that currently need no exclusions.

```sql
CREATE TABLE contact_access (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  contact_id  uuid NOT NULL REFERENCES contact_method(id),
  viewer_id   uuid,                    -- app_user; null only if the actor is gone
  revealed_at timestamptz NOT NULL DEFAULT now()
);
```

RLS-scoped like every domain table, and protected by the same append-only
trigger pattern as `revision` (`drizzle/0001_rls.sql`) — refusing `UPDATE` and
`DELETE` for everyone including the owner. An access log a curator can quietly
edit is not an access log. `OPS-tenant-reset-2026-08-11.md` records what that
trigger cost the one time it was inconvenient, and why it was left intact.

Only the value is secret, so the log stores no value and needs no encryption.

## 5. Writing — who may edit

Curators on anyone. A member on their own linked person only, matched on the same
`membership.person_id` link the rest of the app uses after
`admin-audit-and-roles`. Enforced in `src/lib/actions/`, next to the existing
role checks, never in the form — a disabled button is not a permission model.

**Remove suppresses; it does not delete.** `contact_method` has `auditCols` but
no `softDeleteCols`, so there is no `deleted_at` on this table. Removal sets
`suppressed_at` and `suppressed_by`, which is precisely what those columns are
for and what the §3 read filter already honours, and it stays reversible.

## 6. The Contacts tab

A fourth entry in `TABS` in `details/_components/TabBar.tsx` — the file states
that a new tab is "an entry here, not markup edited in three places" — plus a
`ContactsPanel` following `InfoPanel`'s labelled-row layout, and a form for
adding and editing.

**The form is in the React 19 reset bug class.** It has a type `<select>`, and
`useAfterActionSettles` exists in `src/app/ui/` because that exact shape filed
children under the wrong parents and shipped as a hotfix: React restores a
control to its server-rendered *attribute* after a Server Action, controlled
inputs never update those attributes after mount, and form controls post DOM
state — so the failure writes wrong data rather than wrong pixels. Here it would
save an Instagram handle as a LinkedIn URL. The form uses the hook, and the plan
carries an explicit task to disable it and watch the desync return.

The tab count in the bar shows what the viewer may actually see, which for the
same person differs by who is looking.

## Schema changes

1. Three values appended to `contact_type`.
2. New `contact_access` table, RLS policy, append-only trigger, and an entry in
   `DOMAIN_TABLES`.

`is_primary`, `verified_at` and `export_opt_out` stay unused. Nothing in this
pass reads or writes them. Three honestly unused columns are better than three
wired speculatively — `export_opt_out` in particular would imply export
integration that `gedcom/snapshot.ts` deliberately does not have.

## Testing

Given no component-test harness exists here — a gap recorded by
`GATE-person-profile.md`, `GATE-union-editing.md` and
`GATE-person-details-tabs.md` alike — coverage is repo-and-action-level plus a
browser walk, and the plan says which is which rather than implying the suite
covers the UI.

- **Handle extraction**: accepted forms per platform, and rejected input,
  including the rejection message.
- **Dedupe**: the same profile in three input forms produces one `value_hash`.
- **Visibility**: a matrix over three `visibility` values × curator / owner /
  other member. Includes the curator-cannot-read-`SELF` case as an assertion,
  not a comment.
- **Reveal**: writes exactly one `contact_access` row; refuses when §3 refuses,
  and writes no row when it refuses.
- **Append-only**: `UPDATE` and `DELETE` on `contact_access` are refused as owner.
- **Suppression**: a suppressed row leaves `listForPerson` and stays in the table.
- **Redaction**: extend `dump-redaction.test.ts` with a seeded social profile, so
  the guarantee covers the new types rather than only phone and email.
- **Browser walk** at 1280px and 390px, as three viewers, with the reveal path
  exercised and the desync mutation-check performed.

## Out of scope

`is_primary`, `verified_at`, `export_opt_out`.
Verification of an address by mailing it. Contact-driven invitations — Invites
already has its own flow. Bulk import. A viewer-facing access log; the rows are
written and queryable, but nothing renders them yet, and who gets to read them
is its own decision.

## Hazards carried in from prior work

Recorded here so the plan can act on them rather than rediscovering them.

- The enum-order drift under `drizzle-kit push` / `introspect` (§1).
- The React 19 form reset (§6).
- Production runs Postgres 18 and the migration must reach it before the code
  that reads the new values, per `docs/runbooks/production-migrations.md`.
- Railway autodeploys every push to `main`, so this work stays on a branch.
