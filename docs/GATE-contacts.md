# Gate report — contacts (2026-08-12)

Plan: `docs/superpowers/plans/2026-08-12-contacts.md`, against
`docs/superpowers/specs/2026-08-12-contacts-design.md`. Ledger:
`.superpowers/sdd/2026-08-12-contacts/progress.md`.

Verified on branch **`contacts`**, HEAD `0873417` plus this task's own commit
(Task 9), against the **local test database** (`familytree_test`,
bootstrapped and migrated by `npm test`) and the **local dev database**
(`localhost:5433/familytree`) for the browser check. **Not verified against
production in any way** — nothing in this document is a claim about
production, before or after this branch reaches it. Step 6 (merge to `main`,
which autodeploys `web`) is explicitly out of scope for this task and was not
performed, staged, or recommended.

**Verdict: automated checks pass, including the extended redaction
guarantee (both its ASCII and hex-encoded forms, each with its own mutation
check) and the fix that closed a gap found in this guarantee during this
task's own review; the restore drill was not run and is recorded below as
blocked, not skipped; Task 8's browser walk is preserved and inspectable,
Task 7's is not. A final whole-branch review, run after all nine per-task
reviews and eleven fix rounds above had already passed, found one Critical
(defect instance 6, below — `maskContactValue` rendering an address nearly
in full, server-rendered with no reveal and no `contact_access` row) and
flagged one spec deviation (the add-contact picker offering phone/address).
The Critical was fixed in commit `5ae8f4a` and is closed, covered by a
mutation-checked test. The spec deviation was not fixed by narrowing the
picker: the repo owner resolved it by deciding to ship phone and address in
the UI deliberately and amend the spec instead — a scope decision, made
after this gate doc's checks were run, not a defect this document found
corrected.**

---

## What shipped

Contact details as a fourth tab on `/person/<id>/details`, encrypted at rest,
visibility-scoped, masked by default, and logged on every reveal. **The UI
ships all seven `contact_type` values** — email, mobile and home phone, postal
address, and LinkedIn/Facebook/Instagram profiles.

The spec originally excluded phone and address from the UI. The final
whole-branch review found the shipped picker offered them anyway; the repo
owner resolved that by shipping them deliberately and amending the spec
(2026-08-13), rather than narrowing the picker. See the amendment note in
`docs/superpowers/specs/2026-08-12-contacts-design.md`. The permission model
applies to an address exactly as to an email — `SELF` visibility, the
SQL-enforced read filter, and the `contact_access` log all cover it.

Two consequences of that decision are open, not fixed, and are repeated in
`NOT VERIFIED` below:

- **`ADDRESS` has no normalization.** `repos/contacts.ts`'s `normalize` routes
  phones through `normalizePhoneE164` and socials through
  `normalizeSocialProfile`, but `ADDRESS` falls through to `rawValue.trim()`.
  **Corrected 2026-08-13** (address review, finding 8): this document
  previously said two spellings become two rows `contact_tenant_hash_idx`
  cannot reconcile, which overstates today and understates later. Both halves
  were checked. `contact_tenant_hash_idx` is **not unique** — `CREATE INDEX
  ... USING btree (tenant_id, value_hash)`, `drizzle/0000_red_lucky_pierre.sql`
  — so it permits duplicates by design and reconciles nothing for any type.
  And **nothing in `src/` or `scripts/` ever queries by `value_hash`**: the
  only occurrences are `repos/contacts.ts` writing it, `schema.ts` declaring
  it, and three tests asserting on it. There is no dedupe, merge, or
  "already on file" feature to break. The real cost is deferred and
  permanent: every hash written now is computed from an unnormalized value,
  and a hash cannot be recomputed without decrypting the row. Whenever a
  dedupe feature does arrive it will be silently wrong for every address
  stored before the fix, and correcting it retroactively means a migration
  that decrypts every contact in the database — the one operation this design
  exists to avoid ever needing. Not fixed here; normalization was explicitly
  out of scope for the address-fix pass.
- **Every non-email, non-social type masks to a bare `•••`.** That is the safe
  default the Critical fix installed, but it means several addresses on one
  person are visually identical until revealed.

- **Three social types** (`LINKEDIN`, `FACEBOOK`, `INSTAGRAM`), added to
  `contact_type` by migration `0011_social_contact_types.sql` (pure
  `ALTER TYPE ... ADD VALUE`, no rewrite). `normalizeSocialProfile`
  (`src/lib/domain/social-handles.ts`) accepts a bare handle, an `@handle`,
  the platform's own path-prefixed form, or a full profile URL, and
  canonicalizes all of them to one string — that canonical string *is* the
  dedupe rule, since `value_hash` is derived from it (Task 1, Task 2).
- **Visibility enforced in SQL, not just in the UI.** `MEMBERS` (default),
  `CURATORS`, and `SELF` are filtered inside `contactRepo.listForPerson`'s
  WHERE clause, mirrored by the pure predicate `mayReadContact` so the two
  can be tested for agreement row-for-row. `SELF` is readable only by the
  contact's own owner — deliberately, curators do not get an override
  (Task 4).
- **Every reveal is logged, append-only.** `contact_access`
  (migration `0012_contact_access.sql`) records `(contactId, viewerId,
  revealedAt)` on every successful `contactRepo.reveal`, inside the same
  transaction as the permission check and the decrypt, and inside the same
  transaction as nothing on a refusal — a refused reveal writes no row.
  RLS, an unconditional `BEFORE UPDATE OR DELETE` trigger, and a `REVOKE
  UPDATE ... FROM app_rw` make the table append-only for everyone, the
  owner role included, the same shape `revision` already had (Task 3, Task 5).
- **Write permissions**: a member may add/edit/suppress contacts on their
  own person; a curator may on anyone's; nobody else can. "Remove" is
  suppression (`suppressed_at`/`suppressed_by`), never a hard delete — the
  app's DB role has no `DELETE` grant on `contact_method` at all (confirmed
  the hard way during Task 8's QA) (Task 4, Task 6).
- **The Contacts tab itself**: masked rows with a "Curators only" / "Private"
  pill on restricted visibility, a `RevealButton` that shows/hides plaintext
  in local component state only (never a URL, never `router.push`, never
  `console.log`), a combined add/edit `ContactForm` (type + visibility on
  add; value-only plus a confirmed Remove on edit, matching what
  `updateContactAction` actually accepts), and a `useAfterActionSettles` hook
  that re-asserts both `<select>` values after every server-action settle —
  proven load-bearing by Task 8's mutation check, see below (Task 7, Task 8).
- **Task 9 (this task)**: the fixture (`src/lib/fixtures/sullivan.ts`) now
  seeds an Instagram profile on Emma (`https://www.instagram.com/
  sullivan.emma`) alongside her existing phone and email, and
  `tests/dump-redaction.test.ts` asserts a `pg_dump` of the seeded database
  never contains the plaintext handle `sullivan.emma` **in either form the
  phone/email guarantee checks** — literal ASCII, and hex-encoded (`pg_dump
  --format plain` hex-encodes `bytea`, and `value_encrypted` is `bytea`).
  The first cut of this task shipped the ASCII check alone; review found
  that gap before it left this task (see Defects, instance 5) — the fixed
  version covers both, each with its own mutation check.

Commits: `b50fb8f` (Task 1) · `2af114d` (Task 2) · `a73ce32`/`2a24989`/
`dd313a3`/`d618268` (Task 3) · `6615910` (Task 4) · `0b58490`/`e3081aa`
(Task 5) · `600e2cc`/`008ba83` (Task 6) · `19c4d07` (Task 7) · `fdabb70`/
`eed560a`/`0873417` (Task 8) · Task 9 (this commit).

---

## Automated checks

| Check | Command | Result |
|---|---|---|
| Full suite | `npm test` | **83 files, 815 tests, 0 failing** |
| Typecheck | `npx tsc --noEmit` | clean, exit 0 |
| Lint | `npm run lint` | **0 errors**, 1 warning (`tests/rls-isolation.test.ts:4:30`, `'tenant' is defined but never used` — pre-existing, documented in every prior task on this branch, not introduced here) |
| Build | `npm run build` | Compiled successfully, TypeScript finished, 21 routes generated, no client/server boundary warnings |

```
 Test Files  83 passed (83)
      Tests  815 passed (815)
   Duration  60.88s (transform 554ms, setup 0ms, import 12.89s, tests 42.66s, environment 3ms)
```

815 is up from 810 at the end of Task 8 (813 after Task 8's own fix round 1,
which added `tests/contact-type-labels.test.ts`; 814 after this task's first
redaction assertion; 815 after fix round 1 below added the hex-encoded
counterpart that first cut was missing). Nothing was removed.

### The Step 2 mutation check, both directions (ASCII path only)

`tests/dump-redaction.test.ts`'s first new test asserts a `pg_dump` never
contains the literal ASCII substring `sullivan.emma`. Proving that assertion
is load-bearing rather than decorative requires showing it actually fails
when the guarantee is broken, not just that it passes today.

**GREEN (unmutated)**:
```
 Test Files  1 passed (1)
      Tests  4 passed (4)
```

**RED (mutated)** — temporarily added one line to `seedSullivanFixture`,
writing the same handle into `person.notes` (a plain, unencrypted `text`
column, `src/lib/db/schema.ts:142`) right after the Instagram contact is
seeded:
```ts
await personRepo.update(tx, people.emma, { notes: 'sullivan.emma' })
```
```
 ❯ tests/dump-redaction.test.ts:39:22
     37|
     38|   it('contains no plaintext social handle', () => {
     39|     expect(dump).not.toContain('sullivan.emma')
       |                      ^
     40|
 Test Files  1 failed (1)
      Tests  1 failed | 3 passed (4)
```
Exactly the new test failed — the phone/email redaction tests and the
"dump is real" sanity test were unaffected, so the failure is specific to
the assertion under test, not a side effect of the mutation breaking
something else.

**Reverted**: the `personRepo.update` line was removed. Re-ran GREEN to
confirm: 4/4 passed again.

**This mutation check exercises a `text` column (`person.notes`), so it
proves only that the ASCII path is load-bearing — it says nothing about
`value_encrypted`, which is `bytea` and renders hex-encoded in a
`pg_dump --format plain` output, not as literal ASCII.** That blind spot
shipped in this task's first cut and was found in review before it left the
task — see Defects, instance 5, and the fix directly below.

### Fix round 1's mutation check, both directions (hex path — the gap review found)

Review found that the ASCII-only assertion above could not see a plaintext
handle landing in `value_encrypted` (a silently-failed encryption, say),
because `pg_dump` renders `bytea` columns as hex, not literal text — exactly
the reasoning already documented in the phone/email hex test two lines
above it in the same file. Added the missing counterpart:
```ts
it('contains no hex-encoded plaintext social handle (pg_dump plain format hex-encodes bytea)', () => {
  const dumpLower = dump.toLowerCase()
  const handleHex = Buffer.from('sullivan.emma', 'utf8').toString('hex')
  expect(dumpLower).not.toContain(handleHex)
})
```

**GREEN (unmutated)**:
```
 Test Files  1 passed (1)
      Tests  5 passed (5)
```

**RED (mutated)** — this mutation had to target `value_encrypted` itself,
not a `text` column, to actually exercise the hex path. Temporarily added
one owner-level `UPDATE` (via `adminQuery`, already imported by this test
file for `resetDomainTables`) to `beforeAll`, right after seeding, writing
the raw plaintext bytes of the handle directly into the seeded Instagram
row's ciphertext column — exactly what a silent encryption failure would
leave behind:
```ts
await adminQuery(
  `UPDATE contact_method SET value_encrypted = convert_to('sullivan.emma', 'UTF8') WHERE type = 'INSTAGRAM'`,
)
```
```
 ❯ tests/dump-redaction.test.ts (5 tests | 1 failed) 223ms
     × contains no hex-encoded plaintext social handle (pg_dump plain format hex-encodes bytea) 3ms
 Test Files  1 failed (1)
      Tests  1 failed | 4 passed (5)
```
Exactly the new hex assertion failed. Critically, **the ASCII assertion
("contains no plaintext social handle") stayed green under this exact
mutation** — the plaintext bytes are real bytes in a `bytea` column, so
`pg_dump` still renders them as hex, never as literal ASCII, even though the
column's actual content is unencrypted plaintext. That contrast (hex catches
it, ASCII does not, on the identical broken row) is the whole finding,
demonstrated rather than argued.

**Reverted**: the `UPDATE` line was removed from `beforeAll`, and the
now-unused `adminQuery` import was removed too. Re-ran GREEN to confirm:
5/5 passed again. `git diff tests/dump-redaction.test.ts` against the
`43481ca` commit (which already held the ASCII test from Step 2) shows only
the one new hex-assertion `it` block from this fix round — no residue from
either mutation.

---

## Defects found during the work

Seven things are worth recording from this branch's review history — six
instances of one pattern, plus the pattern itself, which is the part a
future reader benefits from more than any single instance.

### The pattern: an assertion that cannot see the violation it claims to catch

Six tests on this branch read as load-bearing and were not. All six were
caught in review rather than by the suite going red on a real bug — the
fifth caught in review of Task 9 itself, in the one test whose entire job
is proving a secret never leaks; the sixth caught by the final
whole-branch review, after nine per-task reviews and eleven fix rounds had
already passed over the same code:

1. **Task 3** — `tests/contact-access-table.test.ts`'s "refuses UPDATE to the
   app role too" asserted `.not.toContain('UPDATE')` against a live grants
   query. That passes vacuously if the query returns an empty list — wrong
   table name, wrong role, bootstrap never ran — which is exactly the
   failure this test exists to catch. Fixed by routing the same query
   through `appendOnlyGrantProblem` (`src/lib/backup/append-only-grants.ts`,
   an exact-set comparison with a dedicated empty-list branch), the same
   predicate the restore drill's Check 5 uses — one rule governs both.
2. **Task 5** — `contactRepo.reveal`'s "refuses a SELF contact to a curator,
   and logs nothing when it refuses" asserted, via a post-`withTenant`
   `adminQuery`, that zero `contact_access` rows existed. `withTenant` wraps
   its callback in `db.transaction(...)`; a thrown `ContactAccessDenied`
   rolls the whole transaction back, so that query reads zero rows whether
   the insert ran before or after the permission check — rollback erases the
   evidence of a wrongly-ordered insert exactly as cleanly as it erases the
   evidence of a correctly-ordered one. Fixed by adding a second test that
   reads `contact_access` via `tx.select()` *inside* the same `withTenant`
   callback, absorbing the rejection with `expect(...).rejects` so the
   transaction never actually rolls back and mid-transaction state stays
   observable. Mutation-checked: with the insert moved above the check, only
   the new test failed (1 failed, 5 passed) — the old test still passed.
3. **Task 6** — the identical shape, one layer up: `_suppressContact`'s "a
   member may not suppress a contact belonging to someone else" test made
   the same post-hoc, post-rollback assertion about `suppressed_at`. Fixed
   the same way (mid-transaction read, `expect(...).rejects`), and the same
   mutation check reproduced the discrimination: reordering the write above
   the permission check failed only the new assertion (15 passed, 1 failed,
   at the new line).
4. **Tasks 7/8** — no test at all, so a different half of the same family:
   `src/lib/db/queries/contacts.ts`'s `LABELS` map and
   `.../details/labels.ts`'s `CONTACT_TYPE_LABEL` describe the same enum from
   opposite sides of a layering boundary that forces them to be two
   definitions, and they drifted (`PHONE_MOBILE: 'Mobile phone'` vs.
   `'Mobile'`) — caught by eye during Task 8's browser walk, not by any
   test, the same way `GATE-person-details-tabs.md`'s defect 1 records
   `EVENT_TYPE_LABEL` drifting from `EVENT_TYPE_ORDER` on this same
   codebase. Fixed by making the wording match, then (fix round 1) actually
   pinning it: `tests/contact-type-labels.test.ts` checks each map's key set
   against the schema enum independently (so two maps wrong in the same way
   can't pass by agreeing with each other) and then checks the maps against
   each other. Mutation-checked three ways — one wrong value, one deleted
   key, both reverted — all three failed the intended assertion and passed
   clean afterward.
5. **Task 9 (this task, found in review of this task)** — the redaction
   test's own new assertion, added by this task to extend the guarantee to
   social handles, checked only the literal ASCII substring `sullivan.emma`.
   The phone/email test two lines above it in the same file checks **two**
   forms — ASCII and hex-encoded — with a comment explaining why: `pg_dump
   --format plain` hex-encodes `bytea` columns, and `contact_method.
   value_encrypted` is `bytea`. A handle landing in `value_encrypted`
   unencrypted (a silent encryption failure) renders hex-encoded in the
   dump, not as literal ASCII — the ASCII-only assertion could not have seen
   it. **The mutation check performed to prove that assertion load-bearing
   could not have exposed this gap either**: it wrote the handle into
   `person.notes` (a plain `text` column) and proved the ASCII path is
   load-bearing, which is a true but narrower claim than "the redaction
   guarantee holds" — and the first draft of this document reported it
   without naming that limit. Fixed by adding the missing hex assertion
   (matching the phone/email test's exact shape) and mutation-checking it
   with a mutation aimed at the actual blind spot: writing raw plaintext
   bytes directly into `value_encrypted` via an owner-level `UPDATE`, which
   failed only the new hex assertion and left the ASCII assertion green —
   proving, on one broken row, exactly why one form was not enough.
6. **Final whole-branch review (this fix wave, commit `5ae8f4a`), found
   after all nine per-task reviews and eleven fix rounds above had already
   passed** — a Critical. `maskContactValue` (`src/lib/domain/
   social-handles.ts`) fell through to the social-profile branch for a type
   it did not have a case for: `hostOf()` parses any dotted string as a
   hostname, so `maskContactValue('ADDRESS', '12.Elm.Street.Dublin')`
   returned `'12.elm.street.dublin/•••'` — the address rendered nearly in
   full, server-side, into the Contacts tab for every permitted viewer, with
   no reveal action taken and no `contact_access` row written, defeating
   both the masking guarantee and the audit log in the same stroke. This is
   the same defect family as instances 1-5, and its sixth occurrence, not
   only its own new one: `tests/social-handles.test.ts` carried a test named
   `'never returns the whole value for anything longer than the mask'`
   whose entire assertion was
   `expect(maskContactValue('EMAIL', value)).not.toContain('lovelace')` —
   one masked email, checked for one absent substring, nothing about any
   other type — and it passed unchanged on the broken `ADDRESS` behavior,
   for the same reason the other five passing-but-blind assertions did: it
   could not see the violation because it never exercised the input that
   triggers it. Fixed by making the type check a whitelist (`EMAIL`/
   `LINKEDIN`/`FACEBOOK`/`INSTAGRAM` get a partial mask; every other
   recognized type, including `ADDRESS`, returns `'•••'` unconditionally)
   and rewriting the test to drive an `it.each` off the full `contact_type`
   enum with a real secret substring per type — mutation-checked against
   the old fall-through, which it now catches (full detail in this task's
   own report, `.superpowers/sdd/2026-08-12-contacts/final-fix-report.md`,
   Fix 1). **Nine per-task reviews and eleven fix rounds passed over this
   code without catching it; the whole-branch pass caught it on its first
   look.** That is the single strongest piece of evidence in this record for
   why a final review exists, and a future reader deciding whether to skip
   one should find it here.

   The same review also flagged, as a spec deviation rather than a second
   instance of this pattern, that the add-contact picker offered
   `PHONE_MOBILE`/`PHONE_HOME`/`ADDRESS` via `CONTACT_TYPE_ORDER` — a
   constant that appeared zero times in
   `docs/superpowers/plans/2026-08-12-contacts.md` — against a spec that at
   the time read those types as out of scope for the UI. That finding was
   not resolved by narrowing the picker: the repo owner decided, after this
   review, to ship phone and address in the UI deliberately and amend the
   spec instead — a scope decision made outside this gate doc's own checks.
   That change has since landed: `CONTACT_TYPE_ORDER` carries all seven types
   again, `ContactForm.tsx`'s hint names them, and the spec's exclusion was
   replaced by a dated amendment recording both the original reasoning and
   the reversal. The "What shipped" section above is current.

   Worth separating, because the two are easy to conflate: the picker
   offering phone and address was a **scope** deviation, resolved by
   decision. `maskContactValue` returning an address nearly in full was a
   **defect**, and it would have been a defect whether or not those types
   were reachable from the UI — the panel renders every type it finds, and
   the spec always kept phone and address writable from a script. Shipping
   them widened who could reach the leak; it did not create it.

7. **Address-fix wave (commit `fb739fd`), caught by its own re-review and
   closed before merge** — a privacy escalation, and the first entry in this
   list that the fixing wave **introduced** rather than found. That
   distinction is why it is recorded rather than quietly fixed: instances 1-6
   were all pre-existing defects surfaced by review, and a reader could
   reasonably conclude that review's job here is archaeology. This one says
   otherwise. A blocking fix, correctly scoped and correctly tested against
   the defect it was written for, opened a new hole one layer over — and only
   a re-review of the fix itself found it.

   Making `visibility` editable (address review, finding 2) put the field
   behind `assertMayWrite` → `mayWriteContactsOn`, which returns `true` for
   **any curator on anyone**, while `contactRepo.get` is deliberately
   unfiltered. There was no read check. So a curator could take a `SELF`
   contact they are forbidden to read, widen it to `MEMBERS`, and then reveal
   it. Demonstrated end to end rather than argued, on `fb739fd`'s behaviour:

   ```
   reveal before widen : { ok: false, error: 'You do not have access to that contact detail.' }
   widen to MEMBERS    : { ok: true,  data: null }
   stored visibility   : MEMBERS
   reveal after widen  : { ok: true,  data: { value: '12 Secret Lane, Ballydehob' } }
   ```

   That is the whole of what `SELF` guarantees, defeated in three calls, while
   `src/lib/db/queries/contact-permissions.ts` still promised in its own
   comment that "SELF exists so a relative can record a detail the curators do
   not get to read".

   **Fixed** per the repo owner's ruling: you may change a contact's
   visibility only if you may currently **read** it. `_updateContact` now
   requires `mayReadContact(existing, viewerFromCtx(ctx))` whenever
   `input.visibility` is present — the same predicate that governs
   `listForPerson` and `reveal`, so there is one rule rather than a second one
   free to drift from it. The refusal reuses `revealContactAction`'s collapsed
   message verbatim (one shared constant), and the check runs *before* the
   "nothing to save" comparison, so that all three of `MEMBERS`, `CURATORS`
   and `SELF` take an identical path to a byte-identical result — submitting
   each in turn and watching which one reported a no-op would otherwise reveal
   an unreadable row's current setting. The same four-step sequence above now
   refuses at every step and the stored visibility stays `SELF`.

   **One correction to an earlier draft of this entry, because getting it
   wrong here is exactly the failure this list exists to record.** The first
   version of this bullet — and the code comment it was written from — claimed
   the shared message also means "a curator probing contact ids cannot learn
   from the error whether a row exists". **That is false at this action.**
   `_updateContact` throws `'That contact detail no longer exists.'` for an
   absent or suppressed id *before* the visibility guard runs, so an
   existing-but-unreadable row and a nonexistent one are distinguishable by
   their messages. The property that actually holds at `_updateContact` is the
   narrower one stated above: you cannot learn an unreadable row's
   **visibility setting**. The existence-concealing property holds at
   `_revealContact`, which has no earlier not-found branch, and only there.

   It is moot in practice and is not a hole: a value-only edit carries no
   `visibility` key, skips the guard entirely, and succeeds on any existing
   row a curator may write — so ids are enumerable at this action regardless
   of what the error says, and a test pins that behaviour deliberately.
   Nothing needed fixing in code. But the claim was written into a *security*
   comment, where a future reader would most reasonably trust it without
   checking, and it is the sixth time on this branch that a stated property
   turned out not to be delivered by the code beneath it — the first time
   inside a security comment. Corrected in `src/lib/actions/contacts.ts` on
   `CONTACT_ACCESS_DENIED`, which now names which property holds at which
   call site and says which one to rely on.

   **The asymmetry is deliberate and must survive.** A curator may still
   **suppress** a row they cannot read — the accepted cost recorded on
   `mayReadContact` since Task 4. Suppressing is destructive and hands the
   curator nothing; widening is *acquisitive*, converting a value the owner
   withheld into one the curator can read. A test pins the suppress half
   explicitly so that a future reader "tidying up" the inconsistency has to
   delete an assertion that says why it exists.

   **The shape to watch for, and it is a different shape from the six above:**
   every one of those was a test that could not see the violation it claimed
   to cover. This was code — a *new* capability handed to an existing
   permission check without asking whether that check was scoped to it.
   `mayWriteContactsOn` was correct for value edits, and adding a second field
   to the same action silently extended its reach to a field it had never been
   evaluated against. Generalising: when a field joins an existing action, the
   question is not "is this action permitted" but "is this action's permission
   check the right one for *this field*". Editing a value and changing who can
   read it look like one operation and are two.

**The shape to watch for**, stated once so it doesn't need re-deriving next
time: a test that asserts database state *after* a `withTenant`/
`db.transaction` callback has already thrown cannot distinguish "the write
never happened" from "the write happened and was then rolled back" —
Postgres erases both identically. A test that asserts a list *excludes*
something (`.not.toContain`, "no other tests changed") passes vacuously if
the list is empty for an unrelated reason. And — instance 5 — a mutation
check only proves what it mutates: exercising a plaintext `text` column
says nothing about a `bytea` column that pg_dump renders differently, so a
green mutation check on the wrong column is itself a fifth shape of the
same problem, one level up from the assertion it was meant to validate. The
fix in every instance above was the same move at two different levels: read
state *inside* the still-open transaction by absorbing the rejection, or
compare against an *exact* expected set instead of asserting an absence, or
— for instance 5 — mutate the actual thing the assertion is supposed to
guard, not the easiest thing to reach. Every fix above is proved with a
mutation check that shows the assertion failing before it's trusted to mean
anything, and instance 5 is the reminder that the mutation itself has to be
checked for relevance, not just for causing a failure somewhere.

### Near-misses, self-caught before shipping

Two more are worth a line each, because they show the same trap being
caught by the person who introduced it rather than by review:

- **Task 6** — the first draft of "a removed person refuses new contacts
  even for a curator" used a `memberCtx` actor and passed — for the wrong
  reason: `_addContact` checks `assertMayWrite` before `requireLivePerson`,
  so a member (already refused for not owning the person) never reaches the
  removal guard at all. Caught by the implementer tightening a generic
  `toThrow(ActionError)` into a message match and noticing the message came
  from the wrong guard; fixed by switching to `curatorCtx`.
- **Task 8** — the first version of the reveal-hook mutation check asked
  "does an Instagram-labelled row exist," which was a false pass: an
  Instagram row already existed from an earlier step in the same walk, so
  the check read PASS regardless of which type the mutated submission
  actually landed under. Caught by the implementer before treating it as
  evidence; rebuilt around a per-run unique marker value cross-referenced
  against the real `contact_method.type` column.

---

## Browser check

Task 8's walk is the one this gate cites, because it is the one whose
evidence survived — see Ruling 10 in the ledger and "Task 7's walk," below,
for why Task 7's is described but not cited as proof.

Driven by `.superpowers/contacts-check/walk.js` (puppeteer-core against
installed Chrome) against `npm run dev` on `localhost:3000`, backed by the
local dev database. Three real, distinct viewers minted via
`.superpowers/contacts-check/mint-tokens.ts`: a curator linked to Patrick
Sullivan, the owner (a member linked to Ellen Sullivan, the walk's subject),
and an unrelated member with no linked person.

| Item | Result | Artifacts |
|---|---|---|
| Add an email and all three social types | 12/12 assertions (row appears, canonical masked value, plaintext absent from full HTML) | `01-1280-contacts-empty.png`, `02-1280-contacts-four-added.png` |
| Paste a LinkedIn URL under Instagram | Refusal names both platforms; row count unchanged (1→1) | `01-1280-refusal-linkedin-under-instagram.png` |
| Reveal — value appears, URL unchanged, `contact_access` row written | 4/4; two rows in `contact_access` for one Show→Hide→Show sequence, same contact/viewer, ~1.6s apart | `01-1280-reveal-email-shown.png` |
| SELF visibility — invisible to curator, curator's `reveal` refused | Row count 0 for curator; `_revealContactForToken` direct call confirmed `{ ok: false, error: "You do not have access to that contact detail." }` for the curator against the same id a positive-control owner call succeeded on | `01-1280-self-visibility-owner-view.png`, `02-1280-self-visibility-curator-view.png` |
| Remove — confirm dialog, cancel prevents submit, `suppressed_at` set not deleted | 3/3; confirmed against the app's own `withTenant` client, not a raw query — app DB role has no `DELETE` grant on `contact_method` | `01-1280-remove-edit-open.png`, `02-1280-remove-cancelled-row-still-present.png`, `03-1280-remove-confirmed-row-gone.png` |
| Tab count differs by permission | curator "Contacts4" vs. unrelated "Contacts3" after adding one `CURATORS`-visibility row (a `SELF` row can't produce this difference — neither curator nor unrelated member can read it) | `01-1280-tabcount-curator.png`, `02-1280-tabcount-unrelated.png` |
| 390px pass, real touch taps | No page-level horizontal scroll; add/reveal/remove-confirm all work via `.tap()` | `01-390-contacts-tab.png` … `05-390-remove-confirm-dialog-cancelled.png` |
| Mutation check — `useAfterActionSettles` | Hook disabled: INSTAGRAM selected in UI, submission saved under `EMAIL` (the reverted DOM default) — the select visually still read "Instagram" the whole time. Hook restored: same sequence saved under `INSTAGRAM`, canonicalized. Verified by decrypting real `contact_method` rows via `.superpowers/contacts-check/list-contacts.ts`, not by reading the UI | `01-1280-mutation-broken-refused.png`, `02-1280-mutation-broken-resubmitted.png`, `01-1280-mutation-fixed-refused.png`, `02-1280-mutation-fixed-resubmitted.png` |

All artifacts, `walk.js`, `mint-tokens.ts`, and `list-contacts.ts` are
preserved (gitignored, not committed) in `.superpowers/contacts-check/` —
20 numbered screenshots plus the three scripts, confirmed present on disk.

**Task 7's walk** claimed 22/22 puppeteer assertions at 1280px and 390px
(masked values, tab count, tab position, layout, no horizontal scroll) but
its driver script and screenshots were deleted after use and never
committed (Ruling 10, ledger). That claim is plausible and internally
consistent with the rest of the branch but **not independently inspectable**
— it is not re-cited as proof here, and is listed again under NOT VERIFIED.

---

## NOT VERIFIED

Stated plainly so a green suite and a browser walk are not mistaken for full
coverage.

- **Phone and address ship in the UI, but nothing on this branch tested them
  there.** The scope decision landed on 2026-08-13, *after* every automated
  check and the entire browser walk had run. Task 8's walk exercised email and
  the three social types as three viewers at two widths; it never added a
  phone or a postal address through the form, and no screenshot in
  `.superpowers/contacts-check/` shows one. The unit tests cover the repo and
  action layers for all seven types, so the permission model and the access
  log are tested — but the *form* path for phone and address is unwalked.
  `03-390-address-added.png` predates the mask fix and the decision; do not
  read it as verification of current behaviour.
- **`ADDRESS` has no normalization, and nothing tests that it does not.**
  `normalize` in `repos/contacts.ts` sends phones through
  `normalizePhoneE164` and socials through `normalizeSocialProfile`; `ADDRESS`
  falls through to `rawValue.trim()`. So `"12 Elm St"` and `"12 Elm Street"`
  produce different `value_hash` values and become two rows.
  **Corrected 2026-08-13:** this entry previously read "two rows that
  `contact_tenant_hash_idx` cannot reconcile … the exact dedupe failure Task 1
  was written to prevent, now live". Verified against the code, that is wrong
  in the present tense: the index is not unique and nothing anywhere reads
  `value_hash`, so no dedupe exists to fail. The accurate statement is the
  deferred one in "What shipped" above — hashes written now cannot be
  recomputed without decrypting every row, so a dedupe feature added later is
  silently wrong for every address stored before a normalization fix. Nothing
  breaks today; the cost is that it becomes unfixable cheaply.
- **A resubmitted identical VALUE still reports success.** Known and accepted,
  recorded 2026-08-13 by the re-review of the address-fix wave. The
  "Nothing to save" guard in `_updateContact` compares the submitted
  `visibility` against the stored row, so re-posting an unchanged visibility is
  now correctly refused — but the same fix was not applied to `rawValue`.
  Retyping a contact's existing value runs the UPDATE, re-encrypts to fresh
  ciphertext (a new random IV, so the column changes even though the value did
  not), bumps `updated_at`, writes **no** revision (`recordRevisions` drops
  fields whose before and after match, and the hash is unchanged), and reports
  success. The same shape as the visibility bug, on the other field.
  Low severity: nothing is lost, nothing is disclosed, and the row's meaning is
  unchanged — the only cost is a misleading "saved" and a touched
  `updated_at`. **Not fixed deliberately**, because unlike the visibility
  comparison it is not a local change: the action layer cannot tell whether a
  value is unchanged without `normalize()` and `hashContactValue()`, both of
  which live in the repo, so detecting it means either hoisting normalization
  out of `repos/contacts.ts` or having `update` signal "no change" back up to
  the action. Either is a layering decision, not a two-line fix, and it would
  land on the one code path this branch has already re-reviewed twice. See the
  address-fix report's addendum for the fuller reasoning.
- **Phone entry refuses nothing; every number saves.** ⚠ **Rewritten 2026-08-13.**
  The two bullets that stood here described the behaviour before `c2b3722`
  ("every phone number saves, because a refused number is a lost one"), which
  landed on this branch the same day. They said a UK local number was
  "**rejected**" and that extensions "throw a `PhoneNumberError`". Both are now
  false, and `PhoneNumberError` no longer exists — `contact-crypto.ts:6-16`
  records that deliberately, so nothing reintroduces it. What ships:

  - `normalizePhoneE164` (`src/lib/crypto/contact-crypto.ts:90-94`) returns
    E.164 when `libphonenumber-js` recognises the input, and the **trimmed raw
    string verbatim** when it does not. There is no refusal path. An Irish
    local number (`087 990 1234`) and a UK local number (`020 7946 0958`) both
    save, storing exactly what was typed; `+353 87 990 1234` still canonicalises.
  - **Extensions are preserved**, in the raw value, by the same arm:
    `212-555-0142 x123`, `... ext. 123`, `... #123` and
    `+1 212 555 0142;ext=99` all parse as *valid* under the pinned
    `libphonenumber-js` and yield a `parsed.number` with the extension **gone**,
    so returning it would be silent data loss. `parsed.ext` is therefore routed
    to the verbatim arm rather than refused (what it did before `c2b3722`) or
    truncated (what it did before that).
  - `defaultCountry: 'US'` is still hard-coded and no caller overrides it, but
    it now decides only how an *ambiguous local* number is **interpreted**, not
    what is **accepted**. Making it a tenant setting, or inferring it, remains
    open — and is no longer coupled to a re-hash pass (see
    `docs/DEFERRALS-single-user.md` D20).

  **The trade, stated honestly rather than as an unmixed win.** The parser was
  catching typos as a side effect and no longer does. `08 7123 4567` — a real
  Irish number grouped wrong — now saves silently, indistinguishable from a
  legitimately unrecognised format. Nothing validates a phone number any more.
  That is the owner's explicit call, on the reasoning that a wrong number is
  visible on the profile and fixable in an edit while a refused one loses both
  the number and the person's willingness to re-enter it.

  **What it costs the dedupe rule.** `value_hash` is computed over this return
  value, so two spellings of an *unrecognised* number now hash differently —
  the same deferred cost `ADDRESS` already carries, and nothing reads
  `value_hash` today (`labels.ts:90-92`).
- **Every non-email, non-social type masks to a bare `•••`.** Correct and safe
  — it is what closed the Critical — but unverified as a usable interface: a
  person with three addresses shows three identical rows, distinguishable only
  by revealing each one, and each reveal writes a `contact_access` row. Nobody
  has looked at that in a browser.
- **No component-test harness exists in this repo.** `vitest` only — no
  jsdom, no React Testing Library, no Playwright. `RevealButton` and
  `ContactForm` therefore have zero automated tests of their own rendering
  or event-handling logic; their only verification is Task 8's browser
  walk, above. The same gap is recorded in `GATE-person-profile.md`,
  `GATE-union-editing.md`, and `GATE-person-details-tabs.md` for other
  components — it remains open branch over branch.

  **The walk that would close it is written down and has not been run:**
  `docs/QA-contacts.md`, 34 checks in six tiers, with the three viewer
  logins and the subject person already set up. Added 2026-08-13. Note it
  covers ground this document's Browser check section does not — phone and
  address were added to the UI *after* Task 8's walk, editable visibility
  and the Undo gate landed after it too, and neither has ever been seen in
  a browser.

  Note also that the screenshots this document cites as evidence live under
  `.superpowers/`, which is **gitignored**. They exist on the machine that
  produced them and nowhere else, so a reader on another clone cannot open
  them — treat those citations as a record that the walk happened, not as
  evidence they can inspect.
- **The restore drill (Step 3) was not run. This is a block, not a skip.**
  `MIGRATIONS_DATABASE_URL` in `.env` resolves to `postgres://
  localhost:5433/familytree` — the local dev database, not the production
  owner connection the drill compares against. `R2_BUCKET` and
  `R2_ACCOUNT_ID` are declared but empty, so the drill cannot reach the
  backup bucket. `DRILL_DATABASE_URL` is unset. Per
  `docs/runbooks/restore-drill.md`, the supported route is `railway run
  --service backup -- npx tsx scripts/restore-drill.ts`, which injects the
  deployed service's environment — that requires Railway authentication and
  reads production data, which is a human decision, not this task's to
  make. No credentials were invented and no drill result was fabricated.
  **This branch is the first schema change since the drill's benign-error
  carve-out was fixed (`242cc42`), and the first that would exercise Check 5
  (`APPEND_ONLY_TABLES`, covering both `revision` and `contact_access`)
  against a genuine restore rather than the deliberate break Task 3 used to
  prove the check itself works.** Check 5 has vitest coverage
  (`tests/append-only-grants.test.ts`) proving the predicate discriminates,
  but that is not the same claim as "a real restore leaves `app_rw` holding
  exactly `INSERT`/`SELECT` on both tables" — only a real drill run proves
  that, and none has happened against this schema.
- **Task 7's browser walk (22/22 claimed) is not independently inspectable.**
  Its driver script and screenshots were deleted before review and never
  committed. The claim is plausible but rests on the implementer's report
  alone — contrast Task 8's walk, whose artifacts are on disk and cited by
  filename above.
- **From Task 8's own report, named as its own gaps rather than assumed:**
  - The 390px pass did not re-verify SELF-visibility or tab-count behavior
    as distinct mobile checks — both are permission/data questions already
    verified with a real database query at 1280px, and the mobile pass
    spent its budget on confirming touch interaction (`tap()`, not
    `click()`) works for add/reveal/remove-confirm instead.
  - Empty states (`isRemoved`, the canWrite-gated invite sentence, the
    non-owner neutral gap-statement) were not screenshotted or asserted in
    Task 8's walk — Task 7's report notes it briefly saw the empty-invite
    state pre-seed but did not capture it either.
  - A MEMBER viewer who is neither the contact's owner nor a curator was
    never used to visually confirm CURATORS/SELF rows disappear — that
    filtering is covered by `tests/contact-visibility.test.ts` and
    `tests/contacts-panel-rows.test.ts`'s unit tests, not by a screenshot.
- **This gate doc's own automated-check numbers are local-only.** Everything
  above ran against `familytree_test` (bootstrapped and migrated by the test
  run itself) and, for the browser walk, the local dev database. Nothing
  here is evidence about production's schema state, production's grants, or
  production's data.

---

## State left behind

- Local test DB: bootstrapped and migrated by the test run itself, as on
  every `npm test`.
- Local dev DB: carries the test data left by Tasks 7 and 8's browser
  walks — several live and suppressed contacts on Patrick Sullivan and
  Ellen Sullivan (`c5cdea3d-795b-4f1f-a578-065422dda66e`). Harmless
  dev-tenant data; not cleaned up, consistent with both tasks' own stated
  precedent.
- `.superpowers/contacts-check/` (gitignored): 20 numbered screenshots plus
  `walk.js`, `mint-tokens.ts`, `list-contacts.ts`, preserved intentionally
  per Ruling 10 so this gate doc could cite inspectable evidence rather than
  a recollection.
- No drill database, R2 object, or production system was touched — the
  restore drill was not run.
- Branch `contacts` is not merged to `main` and nothing was pushed or
  deployed. Step 6 (merge and deploy) was explicitly out of scope for this
  task and was not staged, prepared, or recommended — that remains the repo
  owner's decision.
