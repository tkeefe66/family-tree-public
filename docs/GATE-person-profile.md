# Gate report — person profile (2026-08-08)

Plan A of the profile work: `docs/superpowers/plans/2026-08-07-person-profile.md`,
against `docs/superpowers/specs/2026-08-07-person-profile-design.md`. Verified on
production at `https://family-tree.tomkeefe.ai` with a real database and a real
browser.

**Verdict: passes, with two known gaps recorded below.** Merged to `main` as
`bf6d29b` (15 commits).

---

## Shipped

"Given name"/"Surname" became **First name**/**Last name**. **Gender** widened to
six values and mapped honestly onto GEDCOM's `SEX` tag, which admits only M/F/U.
**Birthplace** on every create path. **Marriage and divorce dates and places**
recorded on the union rather than either partner. A **date picker that fills the
free-text field** rather than replacing it, so `"abt 1850"` still saves.
**Marital status derived** from the tree with an optional override. A **chaining
banner** so adding a family is one click per person. A **guided maiden-name
workflow**, offered for either partner.

## Test counts

| Check | Result |
|---|---|
| `npm test` | 53 files, **509 tests**, 0 failing (435 at branch start) |
| `npx tsc --noEmit` | clean |
| `npm run lint` | 0 errors, 1 pre-existing warning |
| `npm run build` | clean |

## Live verification transcript

Migrations `0007_gender_values` and `0008_marital_status` were applied to
production **before** the code deployed — the whole-branch review established
that code-first means `42703` on every person read, a total outage rather than a
degraded feature. Verified after: live enum order `M,F,U,NONBINARY,OTHER,
UNDISCLOSED`, `marital_status` present, `marital_status_override` nullable, and
`app_rw` still holding select/update but **not** delete.

| Step | Result |
|---|---|
| `/person/new` labels | First name, Last name, Gender, Born, Birthplace all present |
| Gender options | `F, M, NONBINARY, OTHER, UNDISCLOSED, U` |
| Create with Non-binary + `1991` + "Cork, Ireland" | preview read "Will save as: 1991"; page rendered **Non-binary** |
| **Database round trip** | `sex_at_birth = NONBINARY` — *not* collapsed to `U`; `date_text = '1991'`; birthplace attached to the birth event |
| Marital status, no unions | "Marital status not recorded" — `UNKNOWN`, correctly never `SINGLE` |
| Marriage fields gating | `marriedOn`/`marriedAt` absent under Unknown **and** Partners, present only under Married |
| Add spouse with 1962 / St Mary's | union line rendered `⚭ Married 1962 · St Mary's, Boston`; status derived **Married** |
| Chaining banner | "Robin Nakamura was added. Keep going from them:" with four links, all targeting the **new** person |
| Maiden-name prompts | offered for **both** partners, with symmetric hrefs — not just the wife |
| Maiden-name workflow | prefilled Robin + spouse's surname; result **Robin Profile (née Nakamura)**, birth name preserved |
| Override → Widowed | rendered **"Widowed (set manually)"** |
| Override cleared | back to derived Married; "(set manually)" gone |
| GEDCOM export | `SEX` lines are `M`, `U`, `F` only; `NONBINARY` never reaches the file |
| `/person/new` at 390px | no horizontal overflow |

## Known gaps — deliberately deferred, decided at the gate

**Divorce has no UI.** `setUnionEventAction` shipped with no caller, so `DIVORCED`
is unreachable through the app. The spec said "marriage **and** divorce dates and
places"; only the marriage half landed, and the plan's coverage check marked it
done off the action layer alone.

This has a user-visible consequence **this work introduced**: the add-fact list on
a person's details page has always offered "Divorce", and there was previously no
marital-status display to contradict. Now there is. Recording a Divorce fact
against a *person* shows "Divorce — 1975" in Facts while Marital status directly
below still reads "Married", because divorce is a property of a *union*.

**Marriage details are write-once.** The only writer is spouse creation. So a
wedding-date typo is uncorrectable, a wedding learned later is unrecordable, and a
union scaffolded by adding a child or parent (type `UNKNOWN`) can never be marked
married. Capture-first holds at creation and nowhere after.

Both want the same thing — a union-editing surface — so they are one piece of
work, not two, and that is the next thing to build.

## What the review process caught

Nine tasks, each implemented by a fresh subagent and independently reviewed, then
one whole-branch review. Findings that a green suite could not have surfaced:

1. **The date picker updated the text box but not the preview.** React 19's
   `track()` installs a setter on `.value`, so assigning through it updates the
   change tracker *before* the dispatched event — `updateValueIfChanged` then sees
   no change and never fires `onChange`. Found by reading the installed
   `react-dom` source, not by reasoning about it. Fixed with the native-setter
   bypass.
2. **A marital-status override could never be undone** while the UI offered an
   Undo button on its history row — the column was missing from `undo.ts`'s
   whitelist. A cross-task seam: Task 3 added the column, `undo.ts` was never
   touched.
3. **A partnership could display "Married"** — marriage-date fields rendered
   regardless of union type, producing a union line and a status line that
   contradicted each other on one screen.
4. **Two of the plan's own tests were vacuous.** Hardcoding `partnerHasDeath:
   false` left all seven of one task's tests green; a revision assertion was
   satisfied by a row the *fixture* wrote during setup. Both found by applying the
   mutation rather than reading the test.

Six of the findings across the plan were defects in the plan itself rather than
in the implementations.

## Deferred

Union editing (divorce UI, correcting marriage details, marking an existing union
married) — the next piece of work. Renaming `sex_at_birth` → `gender`, which now
holds gender under its historical name. A round-trip-safe gender export (GEDCOM
`SEX` cannot carry non-binary; GEDCOM 7 adds `X`). "Single" as a derived rather
than asserted state. Contacts and social profiles remain **Plan B**, unstarted.
Remaining minors are in the plan's ledger.

**Enum ordering:** the live `sex_at_birth` order is `M,F,U,NONBINARY,OTHER,
UNDISCLOSED` while `schema.ts` and the snapshots declare a different order.
Harmless — nothing sorts on it and `db:generate` diffs snapshot against schema,
never the live database. It becomes destructive only under `drizzle-kit push` or
`introspect`, which a reviewer confirmed emits `DROP TYPE` plus a full `person`
rewrite. Documented in `drizzle/0007_gender_values.sql`; the lockstep fix is
follow-up work, not a merge gate.

## State left in production

**None.** The gate created two people and removed both by soft delete through the
UI, revision trail intact. Production holds one tenant, one member, and Tom Keefe.
