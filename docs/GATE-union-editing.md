# Gate report — union editing (2026-08-08)

Plan: `docs/superpowers/plans/2026-08-08-union-editing.md`, against
`docs/superpowers/specs/2026-08-08-union-editing-design.md`. This report covers
Task 10 (full-suite gate and manual QA) only.

Verified on branch **`feat/union-editing`** at commit **`8e4e4dc`**
("fix: undo cannot restore a marriage event onto a non-marriage union"),
working tree clean, 14 commits ahead of `main`.

Verified against the **local test database** (`familytree_test`, bootstrapped
and migrated automatically by `npm test` via `scripts/bootstrap-db.ts` /
`scripts/migrate.ts`) and the **local dev database** for the smoke check.
**Not verified against production in any way** at the time of writing. The
branch has since merged and reached production — it is part of the deployed
`main` as of 2026-08-11 — but nothing recorded in this document was checked
there, and none of it should be read as a claim about production.

**Verdict: automated checks pass; manual QA (Step 4 of the brief) was not
performed and is listed below as NOT DONE, with the specific reason.**

---

## Automated checks

| Check | Command | Result |
|---|---|---|
| Full suite | `npm test -- --run` | **57 files, 558 tests, 0 failing** |
| Typecheck | `npx tsc --noEmit` | clean, exit 0 |
| Lint | `npm run lint` | **0 errors**, 1 warning (`tests/rls-isolation.test.ts:4:30`, `'tenant' is defined but never used` — pre-existing, expected, not counted as a failure) |
| Build | `npm run build` | success. Route table includes `ƒ /union/[id]` alongside the rest of the app |

The test count (558) is above both the brief's ≥550 target and the ≥509
floor below which something would need explaining. Nothing was removed.

### Full-suite output (tail)

```
 Test Files  57 passed (57)
      Tests  558 passed (558)
   Start at  16:42:18
   Duration  33.45s (transform 318ms, setup 0ms, import 8.31s, tests 21.64s, environment 2ms)
```

### Build route table (relevant excerpt)

```
Route (app)
┌ ƒ /
├ ○ /_not-found
├ ƒ /account
...
├ ƒ /person/[id]/married-name
├ ƒ /person/new
└ ƒ /union/[id]
```

---

## Smoke check (in place of a real login)

The brief's Step 4 is a nine-point manual QA walkthrough behind
authentication. I cannot complete a real login in this environment, so I did
not attempt to fake one or narrate an expected result. What I could do, and
did, was confirm the route exists, is wired into the app, and does not crash
on bad input — as an unauthenticated request.

Started `npm run dev` in the background, waited for `Ready` in the log
(ready in ~150ms), then:

```
$ curl -sS -o /dev/null -w 'STATUS=%{http_code} REDIRECT=%{redirect_url}\n' \
    http://localhost:3000/union/00000000-0000-0000-0000-000000000000
STATUS=307 REDIRECT=http://localhost:3000/login

$ curl -sS -o /dev/null -w 'STATUS=%{http_code} REDIRECT=%{redirect_url}\n' \
    http://localhost:3000/union/not-a-uuid
STATUS=307 REDIRECT=http://localhost:3000/login
```

Both a well-formed UUID and a deliberately malformed id (`not-a-uuid`)
produced a **307 redirect to `/login`** — no 500, no unhandled exception.
This is the expected, correct result for an unauthenticated request: it
demonstrates the route exists, is reachable at `/union/[id]`, and is behind
auth for both plausible and garbage ids. It does **not** demonstrate anything
about the page's behavior once authenticated — that is exactly the gap Step 4
exists to cover, and it remains open.

Dev server was stopped after the check; confirmed with a failed connection
attempt to `localhost:3000`.

---

## Manual QA — PERFORMED 2026-08-10

Walked in Chrome against `npm run dev` on `localhost:3000`, backed by the local
dev database (`localhost:5433/familytree`, confirmed non-production before any
write). A fresh Sullivan tenant was seeded for the walk — deliberately not the
local `Keefe Family` tenant, which shares production's name. Every claimed
outcome below was checked against the database directly, not read off the
screen.

**Result: 10 of 11 steps pass. One step is covered by test rather than walked.
One defect was found that no automated check could reach — see "Defect found",
below.**

| Step | Result | Evidence |
|---|---|---|
| 1 — `⚭` links to the union page | **PASS** | Link present; accessible name is "Married bet. 1870–1874", not the decorative glyph, so `aria-hidden` on `⚭` is doing its job |
| 2 — scaffolded union married + dated in one save | **PASS** | Header read "Bridget Walsh and an unrecorded partner"; `UNKNOWN → MARRIAGE` plus the event in one submit; stored `date_text="about 1885"`, `qualifier=ABOUT`, place attached. Write ordering held |
| 3 — correcting a date revises, not duplicates | **PASS** | One live MARRIAGE row, same `id`; four grouped date-field revisions (`BETWEEN→EXACT`, start, end, text). No second wedding |
| 4 — clearing falls back and soft-deletes | **PASS** | Tree line changed "Married 1872" → "With Honora Kelly"; event row survives with `deleted_at` set. Revalidation reached the partner's page |
| 5 — leaving MARRIAGE is refused | **PASS** (with defect) | Refused with the exact message, nothing written — **but see the defect below** |
| 6 — divorce ends the union | **PASS** | `is_current true→false` recorded as a revision; checkbox came back unchecked; divorce event stored |
| 7 — clearing a divorce leaves it ended | **not walked** | Server behaviour is unit-tested; step 11 exercised the composite. Isolating it in the browser adds nothing, because the checkbox already reads the server's `false` |
| 8 — no "Divorce" in add-fact | **PASS** | Options are `BIRTH, DEATH, BURIAL, MARRIAGE, IMMIGRATION, NATURALIZATION, RESIDENCE, MILITARY, OCCUPATION, EDUCATION, OTHER` |
| 9 — existing person-level divorce still renders | **PASS** | Planted a legacy `DIVORCE` (1975) directly in the DB; it renders under a "Divorce" heading. **This is the two-list split working — input removed, data preserved** |
| 10 — Status note, tick does not stick | **PASS** | Note on screen; ticking with a divorce recorded wrote nothing and the box reverted to unchecked |
| 11 — clear divorce + tick in one save | **PASS** | Divorce soft-deleted (`deleted=true`), `is_current` back to `true`, note disappeared |

### Defect found: the type `<select>` desynchronises after a refused save

Found at step 5. Not caught by `tsc`, `npm run build`, or any of the 563 tests —
only by walking it.

After a refused save (leaving `MARRIAGE` with a wedding recorded), the DOM
`<select>` snaps back to "Married" while React's `selectedType` stays
`PARTNERSHIP`. Verified rather than inferred: the form did **not** remount (a
marker set on the `<form>` element before submitting survived), yet
`select.value === "MARRIAGE"` while `document.querySelectorAll('fieldset')` was
empty — the Marriage and Divorce sections were still hidden, which only happens
when state is not `MARRIAGE`.

**Mechanism.** React 19 resets the form after a Server Action submits, and a
form reset restores controls to their `selected`/`checked` *attributes* — which
still hold the server's original render. React's `useState` keeps the user's
choice, and React does not re-sync the DOM because its own vdom value never
changed.

**Why it matters.** The refusal says *"Clear the marriage date and place before
changing this to something other than a marriage"* — and the form has just
hidden the very fields it is telling the user to clear. Only a page reload
recovers. The data is safe (the refusal wrote nothing); the recovery path is
what is broken.

**Same mechanism, opposite outcome, at step 10.** The final review predicted the
Status checkbox would keep the user's tick after a save the server declined to
honour. It does not: the reset restores it to the server's `false`, which is
correct. There the attribute agrees with React's intent, so the reset lands
right; on the `<select>` it does not. Both behaviours have the same root cause.

Recorded in `docs/FOLLOWUPS-union-editing.md`. Not fixed here.

### The original list, for reference

Reproduced verbatim from the brief:

> Walk each of these and record the result:
>
> 1. From a person's tree view, click the `⚭` line → the union page opens, headed with both names.
> 2. On a union scaffolded by adding a child (empty partner slot): header reads "X and an unrecorded partner"; set Relationship = Married, enter a wedding date, Save once → both the type and the date persist.
> 3. Correct that date → the tree view's `⚭` line shows the new date; Activity shows one revision, not a second wedding.
> 4. Clear the date and place → the marriage line falls back to the partner name; Activity offers an undo.
> 5. With a marriage recorded, set Relationship = Partners → refused, with the "Clear the marriage date and place first" message and nothing changed. Repeat with "Not recorded".
> 6. Record a divorce → the "current" checkbox comes back unchecked, and the partner's profile reads Divorced.
> 7. Clear the divorce → still not current, and the note about Status is shown.
> 8. Person → Details → Add fact: no "Divorce" in the dropdown.
> 9. Seed a person-level DIVORCE event directly in the DB, reload Details → it still renders under a "Divorce" heading.

Added by the final whole-branch review (Fix 1). The list above would not have
caught this: step 7 only checks that clearing a divorce leaves the union
ended, and nothing in it ever ticks Status while a divorce is still on record —
the one combination the server silently declines to honour.

> 10. With a divorce recorded and **not** cleared, tick "This relationship is
>     current" and Save. The note beside Status must be on screen and must say
>     why the recorded divorce keeps the relationship ended. Then reload the
>     page: the checkbox must not stay ticked (the tick was never saved), and
>     the partner's profile must still read Divorced.
>
>     Note what to expect *before* the reload: the form is uncontrolled by
>     design and this save changes nothing server-side, so the page key does not
>     change, the form does not remount, and the tick stays visible until the
>     reload. That is precisely why the note has to be there — it is the only
>     thing on screen telling the user the tick will not be honoured. If the
>     note is missing, this step fails even though the database is correct.
>
> 11. Same union, now clear the divorce date and place **and** tick Status in
>     the *same* save → the relationship does become current, and the note
>     disappears. (This is the sequence the note in step 10 points the user at;
>     it is what proves the note's advice is true and that the checkbox was
>     never disabled.)

**Note on step 10's "expect the tick to persist until reload".** That
expectation turned out to be wrong in practice — see the walk results above.
The tick reverts immediately, because React's post-Server-Action form reset
restores the checkbox to the server's value. The step's *pass condition* (the
note must be on screen, the tick must not be saved) is unaffected and was met;
only its stated prediction about what the tester would see was inaccurate.

---

## Known limitation: rendering is untested by every automated check above

There is no component-test harness in this repo (`docs/GATE-person-profile.md`
records the same gap, and it has not been closed since). This means:

- The full test suite (558 tests) exercises the union edit action layer, the
  parse/validation logic, and the revalidation fan-out — but never renders
  `/union/[id]` or any component on it.
- `npx tsc --noEmit` checks types, not runtime module boundaries.
- `npm run build` compiles and statically analyzes the route, including the
  server/client split, but — per the plan's own self-review — will **not**
  catch a value export crossing the `'use client'` boundary. That failure
  mode is silent at build time and only surfaces as a runtime crash in the
  browser.
- The smoke check above only reaches the auth redirect; it never reaches
  code inside the authenticated page at all, so it cannot exercise this
  failure mode either.

In short: nothing that ran in this gate would catch a `'use client'`
value-export crash on `/union/[id]`. That risk is real and open until a
human actually loads the page in a browser — i.e., until Step 4 above is
performed.

---

## State left in test/dev environments

Local test DB (`familytree_test`) was bootstrapped and migrated by the test
run itself, as it is on every `npm test` invocation; no manual data was
seeded or left behind. Local dev server was started only to serve two
unauthenticated `curl` requests and was stopped immediately after. No
production system was touched.

---

# Manual QA — PERFORMED 2026-08-11 (form-reset desync fix)

Covers branch **`fix/form-reset-desync`** at commit **`348e854`**
("fix: keep the union type select in step after a refused save"), working tree
clean at the start of the walk. This is the fix for the defect the 2026-08-10
walk found at its step 5, recorded above.

> **`348e854` is not the branch tip.** The whole-branch review afterwards found
> that the component derived "is a marriage recorded?" from the date and place
> **text**, so a live MARRIAGE event with both columns null read as no marriage
> and hid the section again — the same dead end, through a narrower door.
> `7a1a6b3` replaced that derivation with `hasMarriage={marriage !== null}` from
> the page and added both presence flags to the remount key.
>
> **None of the eight steps below were re-walked against it.** They are
> unaffected in principle — every union walked carried a real wedding date, so
> `hasMarriage` and the old text check agree on all of them — and the fix was
> verified at the action layer against a live database by the re-review. But the
> honest statement is that the walk covers `348e854`, and the state `7a1a6b3`
> actually repairs (an event with both fields null) has never been exercised in
> a browser. It is reachable only by undoing a place change from Activity.

Walked in Chrome against `npm run dev` on `localhost:3000`, backed by the local
dev database. `DATABASE_URL` and `MIGRATIONS_DATABASE_URL` were both confirmed
to be `host=localhost port=5433 db=familytree` before any write, by a throwaway
script that printed host/port/database only and was deleted afterwards.
**No production system was touched during this QA, and nothing here is a claim
about production** — including after the branch reached it.

A fresh Sullivan tenant (`82a450c7…`) was seeded with `npm run db:seed`, and a
password login was created against it. The session's tenant was confirmed to be
that tenant — the QA user has exactly one membership, `CURATOR` on `82a450c7…`,
and the person the login landed on belongs to it. This check exists because a
previous run lost time to a stale session for a different tenant.

## Why this walk is the only verification

**The three changes on this branch are invisible to every automated check.**
`npm test -- --run` (572 tests), `npx tsc --noEmit`, `npm run lint` and
`npm run build` all pass, and all of them passed *before* the fix too. There is
still no component-test harness in this repo, so:

- **`useAfterActionSettles` has no automated test**, here or on the shipped
  side where it was introduced (`8e08252`). Adding a harness for it is a
  whole-repo decision, out of scope for this branch.
- The rule in `visibility.ts` *is* unit-tested (`tests/union-visibility.test.ts`),
  and the write-ordering change is pinned by `tests/union-edit.test.ts` — but
  neither test can observe the DOM behaviour those changes exist to produce.

**This browser walk, plus the mutation check below, is the hook's only
verification.** It is stated plainly here so that a future reader does not
mistake a green suite for coverage of this behaviour.

## Automated checks

| Check | Command | Result |
|---|---|---|
| Full suite | `npm test -- --run` | **59 files, 572 tests, 0 failing** |
| Typecheck | `npx tsc --noEmit` | clean, exit 0 |
| Lint | `npm run lint` | **0 errors**, 1 warning (`tests/rls-isolation.test.ts:4:30` — the same pre-existing unused-variable warning as the 2026-08-10 run) |
| Build | `npm run build` | success; route table includes `ƒ /union/[id]` |

```
 Test Files  59 passed (59)
      Tests  572 passed (572)
   Duration  36.75s (transform 318ms, setup 0ms, import 8.62s, tests 24.71s, environment 2ms)
```

## Method: measured, not eyeballed

Every outcome below was read out of the DOM with JavaScript and confirmed
against the database directly. Two specific precautions, both of which have
cost time on this codebase before:

- **Reset vs. remount was measured, never inferred from a screenshot.** Before
  each submit the form element was stamped with `form.dataset.qaMark`. The mark
  surviving means React reset the *same* form element; the mark disappearing
  means the component remounted with fresh server props. A screenshot cannot
  tell these apart, and the whole bug lives in the difference.
- **The submit button was reached via `select.closest('form')`**, never
  `document.querySelector('form button[type=submit]')` — that selector matches
  the header's **Sign out** form first and ends the session.

Step 8 was walked first, because it needs a union with a wedding still
recorded and steps 1–5 consume the only seeded one.

## Results — 8 of 8 pass

| Step | Result | Evidence |
|---|---|---|
| 1 — select Partners, Marriage section stays visible | **PASS** | On the seeded marriage (`6bd6d39f…`, wedding `"between 1870 and 1874"`): before the change `legends = ["Marriage","Divorce"]`; after selecting `PARTNERSHIP`, `legends = ["Marriage"]` with both `marriageDate` and `marriagePlace` still in the DOM. Divorce correctly gone (selection-only rule); Marriage correctly stays (recorded-OR-selected) |
| 2 — save is refused with the clear-the-marriage message | **PASS** | `role=alert` read exactly *"Clear the marriage date and place before changing this to something other than a marriage."* |
| 3 — the dropdown still reads "Partners" | **PASS — and this is the fix** | After the refusal: `qaMark` **survived** (`"step2"`), so this was a React form reset of the same element, not a remount. `select.value === "PARTNERSHIP"`, displayed text `"Partners"` — while the DOM `selected` **attribute** was still on `MARRIAGE`. That divergence is the hook visibly doing its job: the attribute the reset restores to is stale, and the hook writes the live value back over it. `marriageDate` still on screen reading `"between 1870 and 1874"` |
| 4 — clear both without touching the dropdown, save succeeds in **one** submit | **PASS** | Cleared `marriageDate` and `marriagePlace`; `select` untouched at `PARTNERSHIP`. Single submit: `role=alert` **absent**, `qaMark` **gone** (the form remounted on fresh server props — the success signature), `legends = []`. Not refused a second time |
| 5 — database confirms | **PASS** | `family_union.type = PARTNERSHIP`; the MARRIAGE event **row is intact** with `deleted_at` set and `date_text = "between 1870 and 1874"` preserved — soft-deleted, not destroyed |
| 6 — scaffolded `UNKNOWN`: Married + date, one save, both persist | **PASS** | On `d7b8d2f6…`: `UNKNOWN → MARRIAGE`, typed `"12 June 1888"`, one submit. No error; DB shows `type = MARRIAGE` and a live MARRIAGE event with `date_text = "12 June 1888"`. The rule's `selected` half preserves this flow |
| 7 — partnership with nothing recorded shows no Marriage section | **PASS** | On the pristine partnership `97432da7…`: `legends = []`, and neither `marriageDate` nor `marriagePlace` present in the DOM |
| 8 — no-op save changes nothing, adds no revision | **PASS** | Saved the untouched marriage. DB byte-identical (`type MARRIAGE`, event live, same `date_text`); revision count for the union row, for its events, and tenant-wide all unchanged (tenant total stayed at its seeded 1). Activity page still showed only the single pre-existing seed entry. `qaMark` survived, confirming the reset path was exercised rather than a remount papering over it |

## Mutation check — the hook is load-bearing, not merely co-present

A fix with no automated test needs proof it is doing the work. The
`useAfterActionSettles` call in `UnionForm.tsx` was commented out, the dev
server recompiled, and steps 1–3 were repeated **on the same union, with the
same submit**:

| | Dropdown after the refused save |
|---|---|
| Hook **disabled** | `select.value === "MARRIAGE"`, displayed **"Married"** — snapped back, contradicting the error still on screen |
| Hook **restored** | `select.value === "PARTNERSHIP"`, displayed **"Partners"** — the user's choice held |

In both runs `qaMark` survived and the error text was identical, so the only
variable was the hook. The defect reproduces exactly when it is removed and
disappears when it is put back.

Worth noting from the disabled run: the Marriage section **stayed visible**
even with the hook off (`legends = ["Marriage"]`). The visibility rule and the
hook are genuinely independent fixes for two halves of the same dead end —
removing one does not mask the other.

The hook was then restored and `git diff` confirmed the working tree clean
against `348e854`, i.e. the restoration is byte-identical to the committed
version — not a retyped approximation. A final re-walk of steps 1–3 on the
restored build passed.

## State left behind

The local dev database keeps the seeded Sullivan tenant `82a450c7…` with the
walk's edits applied (`6bd6d39f…` now a partnership with a soft-deleted
wedding; `d7b8d2f6…` now a marriage dated 12 June 1888) and one QA login
(`qa-walk@example.test`, `CURATOR` on that tenant only). All throwaway scripts
were deleted and the dev server was stopped. No production system was touched
at any point.
