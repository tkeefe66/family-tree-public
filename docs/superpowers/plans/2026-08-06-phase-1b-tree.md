# Phase 1b: The Tree — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The app becomes a family tree: create and edit people, unions, and children with fuzzy dates; navigate a mobile-first focus-person view; see and undo any change from the revision log; a real design pass makes it legible to elderly relatives.

**Architecture:** Server actions (Next App Router) for all mutations, each wrapped in a session→membership→withTenant pipeline so RLS and revision capture apply automatically. Reads via tenant-scoped query modules (profile bundle, focus bundle) reusing phase-0 repos/traversal. Focus view is a hand-laid-out generation grid (NO graph library — brief §8 defers ELK/dagre to phase 4). Styling: CSS Modules + design tokens (no Tailwind; consistent with existing pages).

**Tech Stack:** Existing stack only. No new runtime dependencies.

## Global Constraints

- Dates are ranges with qualifiers everywhere; `date_text` preserved verbatim; never require a structured date (brief §2.1). Capture-first: an empty or fuzzy date must never block saving (brief §9).
- Every mutation goes through server actions that (1) verify session, (2) verify membership, (3) run inside `withTenant` — no exception, no direct db access from `src/app/**` (guard test from 1a enforces the client.ts boundary; keep it passing).
- Every change writes revision rows via the phase-0 repos; undo restores prior state as a NEW revision (never deletes history) — brief §10 and §12.
- Soft delete only. Anyone can edit anything (open editing, brief §10); the only curator-gated action (merge) is NOT in 1b.
- Assertions: names/events carry `is_preferred`; setting a new preferred clears others (nameRepo pattern from phase 0). Non-preferred assertions are never destroyed by edits.
- A pedigree is a DAG: all displays must survive the Sullivan cousin-marriage fixture (shared grandparents appear once) and the unknown-father case (single-parent unions).
- Focus view per brief §8: focus person centered, parents + grandparents up, children down, siblings and current unions inline; tap any card to re-center. Must be navigable at 390px width.
- UI: high legibility, large tap targets — implementers use the frontend-design:frontend-design skill in the design task. No design-system dependency.
- GEDCOM round-trip CI gate and all 133 existing tests keep passing (schema is UNCHANGED in 1b except membership.linked_person_id usage — column already exists).
- Commit style: `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`; `Skill candidate:` line before each commit; CI green after every push.
- Out of scope (do not build): invites, PURLs, contact UI, share links, GEDCOM UI, media, stories, merge, pedigree/descendant charts, conflicting-assertion resolution panel (phase 2 — 1b only *shows* non-preferred assertions in the facts list).

---

## File Structure

```
src/lib/domain/date-display.ts        # formatDateFields, formatLifespan, parseFreeDate
src/lib/db/queries/profile.ts         # getPersonBundle, getFocusBundle, PersonCard
src/lib/actions/context.ts            # requireMemberAction, runInTenant, ActionResult, wrapAction
src/lib/actions/person.ts             # person/name/event actions
src/lib/actions/family.ts             # union/child actions + relative builders (addParent/addSpouse/addChild/addSibling)
src/lib/actions/undo.ts               # listRevisionsFor, undoRevision
src/app/ui/tokens.css                 # design tokens (imported by root layout)
src/app/ui/*.tsx + *.module.css       # PersonCard, Button, Field, DateInput, PageHeader (shared primitives)
src/app/(authed)/app/page.tsx         # BECOMES the tree entry (redirects to focus person / empty state)
src/app/(authed)/members/page.tsx     # member list moves here
src/app/(authed)/person/[id]/page.tsx           # focus view + profile summary
src/app/(authed)/person/[id]/details/page.tsx   # full facts, edit forms, history + undo
src/app/(authed)/person/[id]/add/[relation]/page.tsx  # add parent|spouse|child|sibling
src/app/(authed)/person/new/page.tsx  # standalone create (incl. "This is me" cold start)
tests/date-display.test.ts  tests/profile-queries.test.ts  tests/actions-context.test.ts
tests/actions-person.test.ts  tests/actions-family.test.ts  tests/undo.test.ts
```

---

### Task 1: Date display + free-date parsing

**Files:** Create `src/lib/domain/date-display.ts`; Test `tests/date-display.test.ts`

**Interfaces:**
- `type DateFieldsLike = { dateQualifier: 'EXACT'|'ABOUT'|'BEFORE'|'AFTER'|'BETWEEN'|'UNKNOWN'; datePrecision: 'DAY'|'MONTH'|'YEAR'; dateStart: string|null; dateEnd: string|null; dateText: string|null }`
- `formatDateFields(f: DateFieldsLike): string` — EXACT DAY `11 May 1923`; MONTH `May 1923`; YEAR `1923`; ABOUT `abt. 1850`; BEFORE `bef. 1900`; AFTER `aft. 31 Mar 1901`; BETWEEN `bet. 1870–1874` (en dash); UNKNOWN → `dateText ?? ''`.
- `formatLifespan(birth: DateFieldsLike|null, death: DateFieldsLike|null): string` — year-only: `1850–1917`, `b. 1990` (living/no death), `d. 1917` (no birth), `''` when neither. ABOUT birth renders `abt. 1850–1917`.
- `parseFreeDate(text: string): Omit<DateFieldsLike,'dateText'> | null` — recognizes (case-insensitive, trimmed): `1923` (EXACT/YEAR), `may 1923` + `05/1923` (EXACT/MONTH), `1923-05-11` + `5/11/1923` + `11 may 1923` (EXACT/DAY), `abt|about|circa|c. 1850` (ABOUT/YEAR), `bef|before 1900` (BEFORE/YEAR), `aft|after 1901` (AFTER/YEAR), `bet|between 1870 and|–|- 1874` (BETWEEN/YEAR, start Jan 1 end Dec 31). Anything else → null (caller stores UNKNOWN + verbatim dateText — parse failure NEVER blocks saving).

- [ ] **Step 1: Failing tests** — one `it` per format above plus: `parseFreeDate('sometime before her wedding')` → null; `parseFreeDate('c. 1850')` → `{dateQualifier:'ABOUT', datePrecision:'YEAR', dateStart:'1850-01-01', dateEnd:null}`; round-trip sanity `formatDateFields({...parseFreeDate('abt 1850')!, dateText:'abt 1850'})` → `'abt. 1850'`; month-name table both directions (`may 1923` ↔ `May 1923`).
- [ ] **Step 2: fail. Step 3: implement (pure module, month tables, regex per pattern — mirror the GEDCOM date module's structure in src/lib/gedcom/date.ts for consistency). Step 4: green + full suite. Step 5: commit** `feat: date display and forgiving free-date parsing`.

---

### Task 2: Profile + focus query bundles

**Files:** Create `src/lib/db/queries/profile.ts`; Test `tests/profile-queries.test.ts`

**Interfaces:**
- `type PersonCard = { id: string; displayName: string; lifespan: string; sexAtBirth: 'M'|'F'|'U' }` — displayName from preferred name (`given surname` trimmed, fallback `'Unnamed person'`); lifespan via `formatLifespan` from preferred BIRTH/DEATH events.
- `getPersonBundle(tx: TenantTx, personId: string): Promise<PersonBundle | null>` where `PersonBundle = { person: Person; names: PersonName[]; events: Event[]; eventPlaces: Map<string,Place> | Record<string,Place>; ownUnions: { union: FamilyUnion; partner: PersonCard | null; children: { card: PersonCard; link: ChildLink }[] }[]; parentUnions: { union: FamilyUnion; parents: PersonCard[]; siblings: PersonCard[] }[] }` — soft-deleted excluded everywhere; null if person missing/deleted.
- `getFocusBundle(tx: TenantTx, personId: string): Promise<FocusBundle | null>` where `FocusBundle = { focus: PersonCard; parents: PersonCard[]; grandparents: PersonCard[]; siblings: PersonCard[]; unions: { partner: PersonCard | null; children: PersonCard[] }[] }` — grandparents deduped by id (cousin-marriage fixture: Patrick/Nora once); siblings = other children of any parent union, deduped, focus excluded.
- `listPeople(tx: TenantTx): Promise<PersonCard[]>` — all non-deleted, sorted by displayName (for pickers).

- [ ] **Step 1: Failing tests** against `seedSullivanFixture()`: Joseph's focus bundle → parents Thomas+Margaret, grandparents exactly {James, Mary O'Brien, Robert, Kate} (4, deduped), siblings []; Ellen's bundle → 2 unions (Daniel: children [Francis]; George: children [Alice, Francis — Francis appears via child_link in BOTH unions]); Daniel's parentUnions → single union with parents [Bridget] only (unknown father, no crash); Mia's parents Liam+Emma; displayName uses ANGLICIZED preferred for Joseph ('Joseph Sullivan'); soft-delete a fixture person via personRepo and assert exclusion; `getPersonBundle(tx, randomUUID())` → null.
- [ ] **Step 2: fail. Step 3: implement** — batched queries (people by id set, names, events for ids, unions by partner, child_links by union), assemble in JS; NO N+1 per person. **Step 4: green + full suite. Step 5: commit** `feat: profile and focus query bundles`.

---

### Task 3: Server-action context

**Files:** Create `src/lib/actions/context.ts`; Test `tests/actions-context.test.ts`

**Interfaces:**
- `type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string }`
- `requireMemberAction(): Promise<{ user: AppUser; tenantId: string; role: 'CURATOR'|'MEMBER'; linkedPersonId: string | null }>` — session via getSessionUser(cookie); no session → `redirect('/login')`; session but zero memberships → throws `ActionError('You are not a member of any family tree yet')`.
- `runInTenant<T>(fn: (tx: TenantTx, ctx: MemberCtx) => Promise<T>): Promise<T>` — requireMemberAction + withTenant composition.
- `wrapAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>>` — catches `ActionError` (message passed through) and RateLimitError (friendly retry message); unexpected errors → console.error + generic 'Something went wrong — nothing was saved.'; `redirect()` throws MUST re-throw (Next uses exceptions for redirects — filter by `isRedirectError` from 'next/dist/client/components/redirect' or check `(e as any)?.digest?.startsWith('NEXT_REDIRECT')`).
- `class ActionError extends Error`

- [ ] **Step 1: Failing tests** — these are DB-backed unit tests calling the pure parts: create user+tenant+membership via adminQuery; stub cookie access by exporting an internal `_requireMemberForToken(token: string)` used by requireMemberAction (tests call the internal with a real session token from createSession; the cookie-reading wrapper stays thin/untested). Cases: valid token → ctx with tenantId+role; token for user with no membership → ActionError; wrapAction passes through ok data, maps ActionError message, maps RateLimitError to message containing 'try again', re-throws a fake NEXT_REDIRECT digest error, converts unexpected Error to the generic message (and console.error was called — vi.spyOn).
- [ ] **Step 2: fail. Step 3: implement. Step 4: green + full suite. Step 5: commit** `feat: server action context (session→membership→tenant pipeline)`.

---

### Task 4: Person / name / event actions

**Files:** Create `src/lib/actions/person.ts`; Test `tests/actions-person.test.ts`

**Interfaces (all `'use server'`, all return `ActionResult<...>`, all attribute `createdBy`/actor = ctx.user.id):**
- `type DateInput = { text: string } ` — raw user text; action pipeline: `parseFreeDate(text)` → structured fields (or UNKNOWN), `dateText` = verbatim text; empty text → no event created / date fields all null+UNKNOWN.
- `createPersonAction(input: { given: string; surname?: string; sex: 'M'|'F'|'U'; birth?: DateInput; isSelf?: boolean }): ActionResult<{ personId: string }>` — person + preferred BIRTH name + optional preferred BIRTH event; `isSelf` sets membership.linked_person_id (cold start "This is me").
- `updatePersonAction({ personId, sex?, notes? })`
- `addNameAction({ personId, type, given, middle?, surname?, suffix?, makePreferred })` / `setPreferredNameAction({ nameId })`
- `addEventAction({ subjectType: 'PERSON'|'UNION', subjectId, type, date?: DateInput, placeText?, description?, makePreferred })` — placeText finds-or-creates place by exact rawText match in-tenant.
- `updateEventAction({ eventId, date?, placeText?, description? })` — via eventRepo.update (revisions captured); date re-parse replaces all five date fields.
- `softDeletePersonAction({ personId })`
- Validation: given-name required non-empty for createPerson; everything else optional. ActionError with human messages.

- [ ] **Step 1: Failing tests** (call actions directly; stub the member context — export internal `_withCtx(ctx, fn)` or make actions accept an injected ctx via a test-only setter like the mailer transport pattern; choose the same pattern as Task 3's `_requireMemberForToken` for consistency): createPerson full path (person, name preferred, birth event with dateText 'abt 1850' → ABOUT/YEAR + verbatim text, revision rows exist for nothing (creates don't revise) ); createPerson with isSelf → membership.linked_person_id set; updatePerson writes revisions; addName makePreferred clears prior preferred; addEvent UNION subject on a fixture union; updateEvent date change captures old/new in revisions; softDelete hides from listPeople; empty given → error 'name'; unparseable date text saved as UNKNOWN with verbatim dateText (capture-first: NEVER an error).
- [ ] **Step 2: fail. Step 3: implement. Step 4: green + full suite. Step 5: commit** `feat: person, name, and event server actions`.

---

### Task 5: Family builders (union / child / relative actions)

**Files:** Create `src/lib/actions/family.ts`; Test `tests/actions-family.test.ts`

**Interfaces:**
- `type NewOrExisting = { existingId: string } | { given: string; surname?: string; sex: 'M'|'F'|'U'; birth?: DateInput }`
- `addSpouseAction({ personId, spouse: NewOrExisting, unionType?: 'MARRIAGE'|'PARTNERSHIP'|'UNKNOWN' }): ActionResult<{ unionId: string; spouseId: string }>` — creates union (partnerA=personId).
- `addChildAction({ unionId, child: NewOrExisting, relationshipToParentA?, relationshipToParentB? }): ActionResult<{ childId: string }>` — defaults BIOLOGICAL/BIOLOGICAL; for a single-parent union default parentB rel UNKNOWN.
- `addChildToPersonAction({ personId, child, otherParent?: NewOrExisting })` — finds a union of personId+otherParent or creates one; no otherParent → finds/creates personId's single-parent union (partnerB null).
- `addParentAction({ childId, parent: NewOrExisting })` — child's existing parentUnion with an open slot (partnerB null) → fills partnerB (via unionRepo update, revision captured); no parent union → create union (partnerA=parent) + child_link (relA BIOLOGICAL, relB UNKNOWN); both slots full in all parent unions → creates an ADDITIONAL single-parent union and links child (step/adoptive scaffold), with relationshipToParentA UNKNOWN — brief allows multiple parent unions.
- `addSiblingAction({ personId, sibling: NewOrExisting })` — links sibling into personId's first parent union; personId has none → create a parentless-parents union? NO: create a new union with both partners null is invalid (partner_a required for traversal? schema allows both null but useless) — instead create single-parent union with a NEW 'Unknown parent'? NO — simplest correct: ActionError 'Add a parent first, then add siblings.' (honest UX, avoids junk people).
- All child links respect per-parent relationship enums; all new people go through the same create path as createPersonAction (name+optional birth).

- [ ] **Step 1: Failing tests** against fixture: addSpouse existing (Liam+new partner → union), addChild to Patrick⚭Nora (new person appears in focus bundle children), addParent fills Bridget's union partnerB (Daniel gains a father; revision row on family_union.partner_b_id), addParent for a person with zero parent unions creates one, addChildToPerson with no otherParent creates single-parent union, addSibling for Mia links into Liam⚭Emma union, addSibling for Bridget (no parent union) → ActionError 'parent first', per-parent rels persisted (ADOPTED case), cousin-marriage safety: addSpouse between Thomas's and Margaret's descendants does NOT loop traversal (run ancestorsOf after).
- [ ] **Step 2: fail. Step 3: implement (unionRepo needs an `update` for partner slot fill — add it following personRepo.update pattern with revisions). Step 4: green + full suite incl. GEDCOM roundtrip. Step 5: commit** `feat: family builder actions (spouse, child, parent, sibling)`.

---

### Task 6: Revision history + undo

**Files:** Create `src/lib/actions/undo.ts`; Test `tests/undo.test.ts`

**Interfaces:**
- `listRevisionsFor(tx, tableName: string, recordId: string): Promise<Revision[]>` (newest first) and `listRecentRevisions(tx, limit=50): Promise<(Revision & { summary: string })[]>` — summary like `'sex_at_birth: M → F'`; redacted rows summarize as `'contact updated'` with NO values.
- `undoRevisionAction({ revisionId }): ActionResult<{ undone: true }>` — rules: table must be one of person|person_name|family_union|child_link|event (contact_method → ActionError 'Contact changes can't be undone from history'); redacted → same error; applies `old_value` back to `field` via a direct tenant-scoped update on the table (dynamic column map, whitelisted per table) AND writes the revision via recordRevisions with `reason: 'undo:{revisionId}'`; undoing an undo works (it's just another revision).
- §12 gate test: "Revision log restores prior state on undo for every mutable table" — for EACH of the five tables: mutate via the real action/repo, undo, assert the field equals the original value AND a new revision row exists with reason `undo:...`.

- [ ] **Step 1: failing tests (the five-table loop + redacted rejection + undo-of-undo + unknown revision id error). Step 2: fail. Step 3: implement (column whitelist per table: person {sex_at_birth, notes, privacy_override, deleted_at?—yes: undoing a soft delete restores the person}, person_name {given, middle, surname, suffix, type, is_preferred}, family_union {partner_a_id, partner_b_id, type, is_current}, child_link {relationship_to_parent_a/b}, event {all five date fields, place_id, description, is_preferred, deleted_at}). Step 4: green + full suite. Step 5: commit** `feat: revision history and one-tap undo`.

---

### Task 7: Design tokens + UI primitives (design pass, part 1)

**Files:** Create `src/app/ui/tokens.css`, `src/app/ui/{Button,Field,DateField,PersonCard,PageHeader,EmptyState}.tsx` + module.css each; Modify root layout + login + (authed) pages to consume tokens.

**REQUIRED SUB-SKILL for the implementer: frontend-design:frontend-design.** Design brief: audience includes elderly relatives on phones — 18px base font floor, 44px+ tap targets, one accent color, warm neutral background, generous whitespace, no icon-only buttons (always labeled), obvious pressed/focus states, WCAG AA contrast. The tree is the product; chrome stays quiet.

**Interfaces (props locked so later tasks compose):**
- `<Button variant='primary'|'quiet'|'danger' type submit|button ...>` ; `<Field label error?>{input}</Field>` ; `<DateField name label defaultText? hint>` — free-text input with live preview line (client component calling parseFreeDate + formatDateFields; shows `Will save as: abt. 1850` or `Saved as written` when unparsed) ; `<PersonCardTile card={PersonCard} href emphasis?>` — the tappable person tile used across focus view/lists ; `<PageHeader title back?>` ; `<EmptyState title body action?>`.
- tokens.css: CSS custom properties (--color-*, --space-*, --radius, --font-*) consumed by ALL module.css files; dark scheme via prefers-color-scheme.

- [ ] Steps: build primitives; restyle existing shell/login/account/members pages with them; `npm run build` clean; visual pass via dev server (screenshot per page with the browser if available, else describe); no test changes beyond keeping suite green. Commit `feat: design tokens and UI primitives`.

---

### Task 8: Focus view + tree entry + cold start

**Files:** Create `src/app/(authed)/person/[id]/page.tsx` (+ module.css), `src/app/(authed)/person/new/page.tsx`, `src/app/(authed)/members/page.tsx`; Modify `src/app/(authed)/app/page.tsx` (becomes tree entry) and (authed) layout nav (Tree | Members | Account).

**Behavior:**
- `/app`: resolve focus target — membership.linked_person_id if set and alive-in-tenant, else first of listPeople, else EMPTY STATE ("Start your family tree" → buttons: 'Add yourself' → /person/new?self=1, 'Add someone else' → /person/new). Redirect to /person/[id] when target exists.
- `/person/[id]`: focus view from getFocusBundle — generation grid: grandparents row (small tiles), parents row, focus row (focus card emphasized + siblings quiet + partner(s)), children row grouped per union. Every non-focus tile links to /person/[thatId]. Below: profile summary (preferred name, lifespan, top facts) + buttons: 'Add parent' 'Add spouse' 'Add child' 'Add sibling' (→ Task 10 routes), 'Details & history' (→ details page). 390px: rows wrap/scroll horizontally per row (overflow-x auto per generation row).
- `/person/new`: create form (given, surname, sex segmented control, DateField birth, notes) → createPersonAction (`isSelf` from ?self=1) → redirect to /person/[id]. 
- `/members`: the old member list (unchanged data, new styling).
- DAG correctness: cousin-marriage — Joseph's grandparent row shows 4 tiles (not 8/duplicated); unknown father — Daniel's parent row shows Bridget alone plus an 'Add parent' affordance.

- [ ] Steps: implement; `npm run build`; manual dev pass against seeded Sullivan dev DB navigating Joseph→Patrick→Ellen (remarriage: two union groups visible)→Mia; verify at 390px viewport (browser tools if available); full suite green; commit `feat: focus-person tree view with cold-start flow`.

---

### Task 9: Person details, facts, history + undo UI

**Files:** Create `src/app/(authed)/person/[id]/details/page.tsx` (+ components in ./_components: FactsList, NamesList, HistoryList — server components with small client form islands).

**Behavior:** three sections —
- Facts: events grouped by type; preferred shown primary, non-preferred listed beneath as 'Also recorded: 1924 (per As told by Aunt Mary)' (source title when sourceId present) — assertions visible, no resolution UI (phase 2). Add-fact form (type select, DateField, place text, description) → addEventAction. Edit per event (inline disclosure) → updateEventAction.
- Names: all variants with type badges, preferred marked; add-name form; 'Make preferred' → setPreferredNameAction.
- History: listRevisionsFor person + that person's names/events (union revisions surface on the union's partners' pages via family_union rows referencing them — keep simple: query revisions where record_id IN (personId, name ids, event ids)); each row: when, who (display name via app_user join — infra join in the query module), summary, 'Undo' button → undoRevisionAction. Soft-deleted person's details page shows a 'This person was removed — Undo?' banner (undo the deleted_at revision).
- Danger zone: 'Remove this person' → softDeletePersonAction → redirect /app with the removal undoable from any member's history view (listRecentRevisions on a /app/activity page — small addition: `/app/activity` listing recent tenant changes with undo buttons; nav link 'Activity').

- [ ] Steps: implement (query additions to profile.ts as needed for revision+user joins); `npm run build`; manual pass: edit Thomas's birth date, see both assertions listed, undo from history, verify restore; remove + undo-restore a person; full suite green; commit `feat: person details with facts, names, history and undo`.

---

### Task 10: Add-relative flows

**Files:** Create `src/app/(authed)/person/[id]/add/[relation]/page.tsx` (one dynamic route handling parent|spouse|child|sibling) + shared `_components/RelativeForm.tsx`.

**Behavior:** RelativeForm = segmented 'New person' | 'Someone already in the tree' (picker from listPeople, excluding invalid choices: self, and for child-add existing ancestors — use ancestorsOf to filter, keeping the DAG sane); new-person fields same as /person/new; child flow additionally shows per-parent relationship selects (default Biological) when the target union has two partners; spouse flow: union type select (Married|Partners|Unknown). Submits to the matching Task-5 action; success → redirect to /person/[focusId]; ActionError shown inline (e.g. sibling-without-parent message). Child-add from focus view targets a specific union when the person has multiple (union picker listing partner names).

- [ ] Steps: implement; manual dev pass: give Daniel a father (fills Bridget's union), add a child to Ellen⚭George with ADOPTED rel, attempt sibling-add on Bridget (friendly error), existing-person spouse (marry two fixture people) then check focus view; `npm run build`; full suite green (esp. traversal + GEDCOM gates); commit `feat: add-relative flows`.

---

### Task 11: Live deploy verification + phase gate

- [x] **Step 1:** ~~Push is already autodeployed~~ — it was NOT: `origin/main` sat 24 commits behind at `00585a4`, so none of tasks 7–10 or the hardening plan was live. Pushed, deployed, verified at web-production-ec45b.up.railway.app. Migration `0003_graph_integrity` applied to prod first (had never run). Verified: magic-link sign-in, cold-start empty state, 'Add yourself' → `linked_person_id`, parent + spouse + child, focus view at 390px with tap-to-recenter, bare-year edit + undo. One defect found and fixed (blank description recorded a spurious revision) plus a red CI secret scan. See `docs/GATE-phase-1b.md`.
- [x] **Step 2:** Suite 34 files / 336 tests / 0 failing; `tsc --noEmit` clean; `npm run lint` 0 errors (1 pre-existing warning); `npm run build` clean.
- [x] **Step 3:** Phase gate report at `docs/GATE-phase-1b.md`.

---

## Self-Review (performed)

- **Spec coverage:** brief §8 focus view (T8, hand-laid grid, re-center taps, 390px) ; §2.1 fuzzy dates end-to-end (T1 parse/format, T4 DateInput pipeline, DateField preview in T7) ; §10 open editing + revision safety (T6 undo everywhere incl. §12 five-table gate, T9 history UI, activity feed) ; §2.3 assertions visible non-destructively (T9 facts list, T4 makePreferred semantics) ; DAG (T2 dedup tests on cousin fixture, T10 ancestor-filtered pickers) ; capture-first (unparseable dates save verbatim, T4 test) ; cold start (T8 empty state + isSelf linking) ; remarriage/unknown-father/adoption all have explicit T2/T5/T10 tests via the Sullivan fixture.
- **Placeholder scan:** UI tasks (7-10) specify locked props/behaviors + manual verification rather than full TSX listings — deliberate: the frontend-design skill owns visual output; all LOGIC (queries, actions, undo, parsing) has full interface contracts and test enumerations. No TBDs.
- **Type consistency:** PersonCard defined T2, consumed T7/T8/T10; DateInput T4 consumed T5/T7; ActionResult/ActionError T3 consumed T4/T5/T6/T10; NewOrExisting T5 consumed T10; unionRepo.update added T5 used by T6 whitelist (family_union partner slots).
