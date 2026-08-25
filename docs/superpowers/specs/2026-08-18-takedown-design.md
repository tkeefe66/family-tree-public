# Takedown — removing a person at their own request

**Date:** 2026-08-18
**Branch:** not yet cut
**Decision it implements:** `docs/FOLLOWUPS-takedown.md` — *"we remove them from the
tree"*, owner, 2026-08-18. That file's seven open questions were worked through with
the owner the same day; §1 below records each answer.
**Closes:** `2026-08-17-admin-panel-design.md` §13.1 ("Consent, takedown, and
DSAR"). ⚠ **Corrected 2026-08-18:** this line previously attributed *"the decision
this spec is least comfortable with"* to that document. The phrase is
`2026-08-17-p2-open-signup-design.md:24`, and its subject is the p2 spec's
discomfort at opening signup without §13.1 — not the admin panel's view of its own
section. The error was inherited verbatim from `FOLLOWUPS-takedown.md:8-9`, which
carries the same correction.
**Prerequisite for:** Task 9 of `docs/superpowers/plans/2026-08-17-p2-open-signup.md` (the public `/signup`
route) and the admin panel. Do not write the admin-panel plan before this ships —
it administers tenants that cannot be created yet, and §13.1 changes what an
operator can do.

**This document carries no status claims.** Nothing here is built.

⚠ **Reviewed and corrected 2026-08-18, the day it was written.** The first draft
claimed *"every factual claim about existing code cites a file and line, and each was
read rather than recalled."* Two independent reviews found that claim was itself
substantially — but not entirely — true: 21 of 25 citations were line-exact, and
three claims were false. All three had been **recalled from
`FOLLOWUPS-takedown.md` rather than read**, which is precisely the defect this
sentence was boasting about avoiding. §0 lists every correction. Design sections
below are rewritten to be correct rather than annotated in place, because an
implementer reads §3 and §5, not the errata — but nothing is deleted without §0
recording what it said and why it was wrong.

---

## 0. Corrections, 2026-08-18 (post-review)

| # | The first draft said | Reality | Where it went |
|---|---|---|---|
| C1 | "Names, events and stories are **already unreachable**, since the person page 404s." | **False.** `getPersonBundleForDetails` (`queries/profile.ts:499`) deliberately skips the `isNull(deletedAt)` gate — its own comment says *"facts/names/history still render"*. `/person/[id]/details` shows a taken-down person's name, facts, stories and memories to **any MEMBER** with the URL; there is no role gate on that page. Two more member-visible leaks: `union.ts:26-38` (`cardFor`, deliberately unfiltered) puts the name in the union page `<h1>`; `invites/repo.ts:180-183` keeps it in the invites list every member reads (D23). | New §3.6 |
| C2 | "The **`revision_no_update` trigger is verified by nothing automated, ever.**" | **False.** `tests/repos-revisions.test.ts:156-164` asserts `UPDATE revision` raises `/append-only/` **as admin**, so the grant is not in play and only the trigger can raise it. It runs in CI on every push and PR. The true and still-sufficient claim is *"nothing automated verifies it on the **production** database."* | §5.1, rewritten |
| C3 | "`linkedPersonId` is left pointing at the removed person, so `invites/repo.ts:157` treats them as still claimed." | **Self-contradicting.** `linkedPersonId` is a column on `membership` (`schema.ts:109`), and `_removeMember` **hard-deletes the membership row** (`members.ts:64-67`, D9). Step 5 destroys the link step 5's rationale depended on — and the person then reads as *unclaimed*, reopening the invite path including the OPEN bearer-token invite (D24). | §3.3, rewritten |
| C4 | Blast radius stated flatly as "person + contacts + membership + sessions". | Membership is skipped in **most** cases and sessions are conditional. §1 Q2 now says so. | §1, §3.3 |
| C5 | "Bumping `CURRENT_CONSENT_VERSIONS.privacy` means all three members are **re-asked**." | **There is no consent UI.** `recordConsentIfNeeded` (`consent.ts:55-88`) silently INSERTs at sign-in from three auth callbacks. Nobody is asked anything, so a bump writes a *fresh* row asserting agreement to text still never shown — reproducing the untrue record the paragraph exists to prevent. The word "re-asked" was inherited from the wrong doc comment at `consent.ts:19`. | §4.1, rewritten |
| C6 | §5.1 proposed a **daily cron** asserting the trigger exists, as a **prerequisite** for the purge runbook. | Wrong mechanism, wrong place. **DDL in Postgres is transactional**, so a purge written as one `BEGIN; DROP TRIGGER; DELETE; CREATE TRIGGER; verify; COMMIT;` cannot leave the trigger off — the hazard was self-inflicted by the proposed procedure. A daily *existence* check is also weaker than a *bites* test: a trigger recreated with the wrong event list passes it. And its only host is the unmonitored `backup` cron (autodeploy off, no alerting, D-register 263-264) — the same lapse-prone manual check one indirection further from attention. | §5.1, rewritten |
| C7 | Step 5 "reusing `_removeMember`'s body". | **Throws for ~29 of 32 production people.** `members.ts:51`: `if (!target) throw new ActionError('That person is not a member of this tree.')`. Most people in a tree hold no account, so the whole transaction rolls back — including the suppression. The cascade also has a `personId` and needs a `userId`, which the draft never resolved. | §3.2, §3.3 |
| C8 | `retractTakedown` "un-suppresses the contacts". | **Unimplementable as written.** Nothing recorded *which* contacts the cascade suppressed; `contactRepo.suppress` is idempotent and calls `new Date()` **per row** (`contacts.ts:214`), so there is no shared timestamp to match on. Un-suppressing everything would resurrect contacts the person had removed months earlier for unrelated reasons. `personRepo.softDelete` likewise does not check whether the person was already removed. | §3.1 (`group_id`), §3.5 |
| C9 | §3.5 closed the partial-restore hole via `isUndoOffered`. | **Insufficient.** `isUndoOffered` governs the Activity feed only. The button that restores a removed person is on the details page, built from `findRemovalRevision` (`details/page.tsx:29-34,96-104`), which never consults it — and `undoRevisionAction` is an independently reachable POST (D2). `isUndoOffered` is also a pure sync predicate; knowing "this is a takedown" needs a DB read. | §3.5, rewritten |
| C10 | Four imprecise citations. | `members.ts:38-42` → **37-41**. `restore-drill.md:351` → the "independent eyeball checks" phrase is at **349**. `DangerZone.tsx` defaults to `label = 'Remove this person'`; *"Remove from the tree"* is passed in at `person/[id]/page.tsx:225`, and it calls `submitRemovePerson` one hop before `softDeletePersonAction`. The OPS NULL-population table already has three rows, so a purge population is its **fourth**. | inline |
| C11 | "nothing under `src/app/` renders the words 'Terms' or 'Privacy'." | Overstated. `login/page.tsx:12` renders *"your agreement to the terms"* on the `?error=consent` path. Lowercase, and it strengthens the point rather than weakening it. | §4.1 |
| C12 | §2.3 "the feed names nobody." | Rhetorical slip — the feed names the **actor**. The intended claim (it does not name the *removed person*) is correct and the citations support it. | §2.3 |

**Two reviews, deliberately different lenses.** One verified every citation and hunted
the universal negative in C2; the other attacked the design and found C1, C3, C7, C8,
C9. The overlap was small, which is the argument for both.

**C13–C16, added while the implementation plan was being written, 2026-08-18.**

| # | The spec said | Reality |
|---|---|---|
| C13 | §3.1: `group_id` "is the same `group_id` the cascade's revisions already share." | **False.** `personRepo.softDelete` minted its own internally and returned void; `contactRepo.suppress` wrote `group_id NULL`. Nothing was shared. |
| C14 | §3.1: the cascade "must also record whether the person was already soft-deleted." | **Unnecessary, and weaker than what exists.** `softDelete` already records the `before` pair in the revision. A boolean records that it happened; the revision records what to restore. |
| C15 | §3.2 step 5: resolve `personId → userId` via `linkedMemberFor`. | **Wrong client.** That function runs on the bare `db` handle, so it reads outside the cascade's transaction and outside its rollback. The membership read goes through `tx`, as `_removeMember`'s does. |
| C16 | §3.6's table omits `contactRepo.listForPerson`. | **Correct, and worth stating.** It already gates on `personIsLive`. A takedown check there would be dead code. |

**C17–C20, added by the implementation itself, 2026-08-18.** Not spec errors caught
before coding — claims the plan or an earlier draft made that did not survive contact
with the code, found while building or reviewing Tasks 0–10.

| # | The plan or spec said | Reality |
|---|---|---|
| C17 | Task 0: a raw-SQL fixture "would not carry the revisions later tasks assert on," so fixtures must be built from repo calls. | **The stated reason is false.** Create-path repo methods never call `recordRevisions` — `stories.ts:56-60`'s `create` writes no revision at all, and `recordRevisions` only ever diffs an explicit `before`/`after` pair supplied by `update`/`softDelete`. No trigger backs it either. Revisions appear only when a *later* task mutates a fixture row, and that path reads current state through `repo.get()` — it does not care how the row was inserted. **Building fixtures from repos is still correct, for real reasons that have nothing to do with revisions:** `contactRepo.add` runs encryption, hashing and `assertNotBlank`; `nameRepo.add` runs the `clearPreferredNames` sibling-demotion invariant. A raw INSERT would skip both. ⚠ **Citation corrected 2026-08-18.** This row originally cited `stories.ts:33-35` for `create`. That was accurate when written but stale by the time this table was committed — the C20 fix below inserted a long comment above `listForPerson` on this same branch and pushed `create` down to its current lines. Caught by review, not by re-reading the file before committing; see the note after this table. |
| C18 | Task 1's sample grant test asserted `app_rw` CAN update `retracted_at`, via a raw app-pool query outside `withTenant`. | **Vacuous, in exactly the shape AGENTS.md's own RLS trap warns about.** `takedown` carries `FORCE ROW LEVEL SECURITY`; a query that never calls `withTenant` never sets `app.tenant_id`, so the row is invisible on that connection and the `UPDATE` matches zero rows. `.resolves.toBeDefined()` passes identically whether the grant works or is missing entirely. Proven live during review: the rewritten test's own comment records the failure mode, and commit `fa34145` rewrote it to run through `withTenant` and assert `retracted_at` actually comes back non-null. **Generalise it:** any test asserting a *successful* app-role write must run through `withTenant`, or RLS silence makes it pass against broken code. |
| C19 | Task 5's sample code passed the cascade's `group_id` on the membership revision. | **Wrong — the membership revision must not carry it.** Doing so produces a group spanning `(person, personId)` and `(membership, userId)`, and `_undoRevisionGroup` (`undo.ts:525-529`) throws for exactly that shape — every member of a group must share one `(tableName, recordId)` pair. `collapseRevisionGroups` also merges such a group into one Activity entry with one Undo button. Live under the `'removed'` outcome: Undo on that person's removal threw, while the other three outcomes (no membership, self-takedown, last-curator-equivalent) undid normally because they never touch `membership`. Fixed in `3a4443e` — the membership `recordRevisions` call now passes no `groupId`, matching `_removeMember`'s own ungrouped write. The plan's own R1 table already said membership revisions stay ungrouped; its Task 5 sample body contradicted it. ⚠ **Citation corrected 2026-08-18.** This row originally cited `undo.ts:492-499`. The real check is at `undo.ts:525-529` (the function itself starts at `:518`). The wrong number was copied from a citation that was itself already stale in two comments inside `takedown.ts` (now also corrected) rather than read fresh from `undo.ts` — see the note after this table. |
| C20 | §3.6 justified filtering `storyRepo.listForPerson` on person liveness because a story about an ordinarily-removed person is "already unreachable through the UI." | **False, and the branch changes behaviour beyond takedown as a result.** `TabBar` renders all four tabs (Info/Personality/Stories/Contacts) unconditionally, and `details/page.tsx`'s memories fetch runs whenever `bundle` is non-null — true for an ordinarily soft-deleted person, since `getPersonBundleForDetails` deliberately skips the `deletedAt` gate (C1). So the Stories/Personality tab actually rendered a removed person's memories before this change. The fix (`stories.ts:24-43`, its own comment records the correction) gates on person liveness for **every** removal, ordinary or takedown — deliberately, matching the precedent set for contacts in `6c14fb4` ("a removed person's contacts are no longer readable"), for the same undo-safety reasoning. The stated justification was wrong; the change made was still right. |

**Citation drift within a single branch is itself a finding, worth a sentence
here rather than a silent fix.** Two of these eight corrections — C17 and
C19 — cited line numbers that were accurate when first found but had already
moved by the time this table was committed, because other commits on this
same branch (chiefly the C20 fix) shifted the files out from under them.
C19's wrong number had a second life: it was copied from a citation already
stale inside two `takedown.ts` comments, so the same drift propagated a
third time before review caught it. `git log -p` confirms both were once
correct rather than fabricated. This table exists to catalogue claims that
read as verified and are not; a table can commit exactly that defect about
its own citations if they are carried forward from an earlier pass instead
of re-read at commit time, which is precisely what happened here.

**Also worth a line, not a numbered correction: §3.7's framing was half wrong.**
`_addSpouse`'s duplicate-partner guard (the "already recorded as this person's
partner" refusal) structurally cannot fire against a taken-down party — both ids
reaching that branch already passed `requireLivePerson` (`family.ts:345`), so the
occupant is always live by construction. Only `adoptUnionAsSpouse`'s open-slot guard
(§3.7's other refusal) was ever reachable against an invisible occupant, because it
reads the raw union row rather than a liveness-filtered one. Both refusals were
reworded anyway (Task 8c) to state the rule rather than assert a nameable relationship
is on screen, so the fix does not depend on which guard could actually fire — but the
spec's framing treated them as one problem when only one of the two was ever real.

---

## 1. The seven answers

Recorded verbatim in substance, because everything below is a consequence of them
rather than a re-derivation.

| # | Question | Answer |
|---|---|---|
| 1 | Suppress or erase? | **Suppress**, with an owner-run purge available on request as a separate, documented, off-app step. The UI never says "erased" or "deleted forever" on the default path. |
| 2 | What is the blast radius? | Person **+ every contact row**, plus their membership and sessions **where they have them — see §3.3, which is the common case, and §3.4**. Names, events and stories are kept for reversal and **gated at the read paths instead** (§3.6). ⚠ The first draft justified keeping them as "already unreachable"; see C1. |
| 3 | What do other members see? | **Nothing** in the tree. No tombstone. A curator-visible `takedown` record exists so nobody re-adds them by accident. |
| 4 | Who can ask, and how do they prove it? | **Out of band; the curator judges.** Requires a published contact route, which means `/privacy` has to exist — it does not today. No unauthenticated endpoint may confirm whether a person is in a tree. |
| 5 | Who executes, how fast? | **CURATOR only**, same gate as undo. Published target: **30 days**. Owner is the backstop. ⚠ **Amended 2026-08-18 (§8.2 answered).** The 30 days stands as the *curator-facing* target but is **not published globally** — `/privacy` promises only what the operator controls (pass the request on within 7 days). "Owner is the backstop" is **withdrawn as unbuilt**: the backstop needs cross-tenant takedown, which §7 excludes. §3.8 adds the intake row that makes any of this measurable. |
| 6 | Does it cross tenants? | **No**, and the published copy says so plainly. |
| 7 | What about backups? | Nightly dumps already age out at 30 days. Weekly GEDCOMs get a **12-month** prune, and the published copy commits to that. No archive is rewritten. ⚠ **Amended 2026-08-18 (§8.1 answered).** "Nightly dumps already age out at 30 days" is a claim about a delete branch that **has never once executed** — see §8.1's measurement and §5.2. The published commitment is **per-copy**, not per-person (§4.1), and it names the provider's own backups as outside this application's control. |

**Why "suppress" is not a hedge.** `revision` is append-only by trigger
(`revision_no_update`, `drizzle/0001_rls.sql:30-31`) *and* by grant (`app_rw` holds
`INSERT, SELECT` only, `:34`). Nothing the application runs can remove a name from
it. Describing suppression as erasure to a requester would be a promise the database
refuses to keep — the same failure `members/role-label.ts` was written to stop.

---

## 2. What the code already does — five things right, two gaps

`FOLLOWUPS-takedown.md` argued a takedown needs "a defined blast radius before it is
code," and listed what would break. Read against the code, most of that list is
already handled and a different problem is real. This section exists so the spec is
built on the second list, not the first.

**Already correct, do not build:**

1. **A removed parent does not sever the family.** `buildTreeUnions`
   (`queries/profile.ts:538-568`) nulls only the slot whose person is invisible;
   `childIds` drops only children who are themselves invisible. The union survives
   with one empty slot and the children still attached.
2. **Captions blank themselves.** `TreeChart.tsx:214` filters nulls out of
   `parentNames`, so a child's "Child of X and Y" silently becomes "Child of Y". The
   brief's claim that *"suppressing X does not by itself blank those captions"* does
   not survive checking.
3. **Activity does not name the removed person.** The feed renders `summary` + time +
   actor only (`activity/page.tsx:79-84`), and a removal summarises as
   `Removed by <actor>` (`undo.ts:367-374`). The brief's concern that an Activity
   entry is "itself a new revision row about the person who asked to be forgotten" is
   half-right: the rows exist regardless of the feed, and the feed names the ACTOR
   but never the removed person.
4. **A dangling `linkedPersonId` is tolerated.** `tree/page.tsx:62` guards it —
   `graph.people[linkedPersonId]` misses for a removed person, so `viewerId` degrades
   to `null`. Suppressed contacts are filtered regardless.
5. **Cross-tenant correlation is structurally impossible.** `hashKey` derives per
   tenant (`contact-crypto.ts:57-59`, `contact-hash|${tenantId}`), so one phone number
   in two trees produces two different hashes. Q6's answer is not merely unbuilt; the
   alternative would mean deliberately weakening this.

**The two real gaps, neither of which the brief mentions:**

6. **`_softDeletePerson` is a single-row write** (`actions/person.ts:486-499`). It
   cascades to nothing. A removed person's `contact_method` rows keep
   `suppressed_at = null` — unreachable through the UI, since the person page 404s,
   but still live, still decryptable, and still in the tenant hash index. Combined
   with **D5** (contact ids are enumerable at `_updateContact`), "removed" today
   leaves a removed person's phone number readable by any curator holding an id.
   Closing this is the substance of §3.
7. **The details page does NOT 404 for a removed person, by design.**
   `getPersonBundleForDetails` (`queries/profile.ts:499`) skips the
   `isNull(deletedAt)` gate so the "Removed — Undo?" banner can render the record
   behind it. So a taken-down person's name, facts, stories and memories stay
   visible to **any MEMBER** holding the URL. Same for `union.ts:26-38` (the union
   page `<h1>`) and `invites/repo.ts:180-183` (the invites list, which D23 shows to
   every member). **This is the finding that reshaped the spec** — see C1 and §3.6.

---

## 3. The cascade

### 3.1 The `takedown` table

Tenant-scoped, RLS like every domain table.

```
takedown
  id             uuid pk
  tenant_id      uuid not null
  person_id      uuid not null
  requested_at   timestamptz not null   -- when they asked; the curator enters it
  honoured_at    timestamptz not null   -- when the cascade ran
  recorded_by    uuid not null          -- the curator's app_user id
  verification_method  enum not null    -- HOW the curator judged it was them (§8.3)
  verification_ref     text             -- nullable; a reference, never a narrative
  group_id       uuid not null          -- the cascade's revision group_id (see below)
  retracted_at   timestamptz            -- nullable
  retracted_by   uuid                   -- nullable

  -- One live takedown per person. Makes "is this person under takedown now" a
  -- plain lookup rather than the max() the append-only alternative would need.
  UNIQUE (tenant_id, person_id) WHERE retracted_at IS NULL
```

**`group_id` is load-bearing and was missing from the first draft (C8).** It is the
same `group_id` the cascade's revisions already share, and three separate things need
it: the undo refusal (§3.5) must recognise a `person.deleted_at` revision as
belonging to a takedown; `retractTakedown` must know *which* contacts this cascade
suppressed rather than un-suppressing every suppressed contact the person ever had;
and the purge runbook needs to find the cascade's rows. Without it, retraction is not
implementable — `contactRepo.suppress` is idempotent and stamps `new Date()` per row
(`contacts.ts:214`), so there is no shared timestamp to reverse by.

The cascade must also record **whether the person was already soft-deleted** when it
ran (`personRepo.softDelete` does not check). Otherwise retracting a takedown of an
already-removed duplicate un-deletes someone removed for an unrelated reason.

**Not append-only, deliberately.** `retracted_at` is the house soft-delete idiom, and
the re-add warning needs "is this person under takedown *now*", which an append-only
two-row design turns into a `max()` query for no gain. The app role gets column-level
`UPDATE` on `retracted_at, retracted_by` only — the pattern migration `0015`
established for `app_user`.

⚠ **Rewritten 2026-08-18 after the owner answered §8.3.** This paragraph read:
*"`identity_note` is `not null` on purpose. Q4's answer is that the curator's
judgement is the proof, so a takedown with no record of how they judged is a takedown
with no proof at all."* The reasoning survives; the column does not. Free text invites
the curator to write down *why* they believed it — matched phone numbers, a photo of a
licence — which is **new, more sensitive identifying data created by the act of
forgetting**, kept indefinitely, in the clear in every nightly dump, and after a full
purge the only surviving assertion the person existed.

**So: a bounded `verification_method` enum, `not null`, plus a nullable
`verification_ref`.** The enum is the proof Q4 asks for; the reference is a pointer,
never a narrative:

| Value | Means |
|---|---|
| `KNOWN_TO_CURATOR` | The curator knows them personally. **The expected value in a family tree**, and the reason a free-text box would mostly have held one word anyway. |
| `EMAIL_ON_FILE` | The request came from an address already recorded against them. |
| `PHONE_ON_FILE` | Same, by phone. |
| `IN_PERSON` | Asked face to face. |
| `OTHER` | Anything else; `verification_ref` becomes the place to point at the record. |

`verification_ref` holds a ticket id, a message id, a date — a handle for something
stored elsewhere under its own retention. **The UI must say so at the point of
entry**, or a free-text field with a short label collects exactly the narrative the
enum exists to avoid. A `LENGTH(verification_ref) <= 100` check constraint makes that
structural rather than advisory.

**`takedown.person_id` gets no `ON DELETE` action — `RESTRICT` (the default).** §8
left this unspecified, and the two available answers are both wrong by accident:
`CASCADE` would silently delete the takedown record during a purge, destroying the
only evidence the request was ever honoured, while an unconsidered `RESTRICT` makes
the purge fail mid-transaction on a foreign key. Choosing `RESTRICT` deliberately
forces the purge runbook (§5.3) to make the takedown row an **explicit, decided
step** rather than a silent casualty — which is what §5.3's own third bullet asks
for. The same reasoning already applies to `contact_access` there.

### 3.2 The action

`src/lib/actions/takedown.ts`, one transaction, one `group_id`:

1. **Gate:** `ctx.role !== 'CURATOR'` → `ActionError`. The `members.ts:34` idiom.
2. `lockTenantGraph(tx, ctx.tenantId)` — the invariant `_softDeletePerson` already
   holds, for the reason its comment gives.
3. `personRepo.softDelete(tx, personId, ctx.user.id)`
4. `contactRepo.suppress` over **`_listForPersonUnfiltered`**, not `listForPerson`.
   Unfiltered is load-bearing: a curator may not be permitted to *read* a `SELF`
   contact but must still be able to suppress it. That is **D4**'s shape, and here it
   is the correct behaviour rather than a deferral — the private contacts are the ones
   most likely to be the reason for the request.
5. **Membership, if they have one.** Resolve `personId` → `userId` via
   `linkedMemberFor` (`invites/repo.ts:154-160`) FIRST. **Most people in a tree hold
   no account** — 32 people, 3 members — so "no membership" is the ordinary path, not
   an error. `_removeMember`'s body cannot be reused wholesale: it throws for a
   non-member (`members.ts:51`) and would roll the whole cascade back (C7). The
   branch logic lives in the takedown action; only the delete-plus-revision core is
   shared.
6. Insert the `takedown` row.
7. **After commit:** session revocation, conditionally — see §3.4. It runs on `db`,
   not `tx` (`sessions.ts:78`), so it cannot join the transaction. It fails in the
   safe direction: membership is already gone, so a lingering session loses access on
   its next request anyway.

### 3.3 The membership step has three outcomes, and "skipped" is the common one

Two separate refusals exist in `_removeMember`, and the first draft named only the
rarer of them.

**Self-removal is refused outright** (`members.ts:37-41`): *"You cannot remove your
own access. Ask another curator to do it."* Its own comment notes the last-curator
guard is unreachable while that holds. So the blocking case is **any curator taking
down their own record**, even with five other curators — the likely request being
*"I don't want my details in this tree, but I'll keep running it for the family."*

**And a non-member throws** (`members.ts:51`). Since most people in a family tree
have no account at all, that is the majority path, and treating it as an error would
roll back the suppression for roughly 29 of 32 production people (C7).

**One rule: the transaction always commits the person and contact suppression. The
membership step is conditional, and the result names what was not done.**

| Case | Frequency | Person + contacts | Membership | Message |
|---|---|---|---|---|
| No membership | **the common case** | suppressed | n/a | — |
| Self-takedown | occasional | suppressed | skipped | "Your record is off the tree. You still have curator access." |
| Target is the last curator | rare | suppressed | skipped | "Appoint another curator to also end their access." |
| Member, not self, not last curator | occasional | suppressed | removed | — |

**Live invites must be revoked in the same transaction.** `invite.personId` outlives
the person, and the first draft never mentioned it.

⚠ **The first draft's rationale here was self-contradicting (C3).** It argued that
leaving `linkedPersonId` pointing at the removed person keeps them un-re-invitable
via `invites/repo.ts:157`. But `linkedPersonId` is a column *on `membership`*, and
`_removeMember` hard-deletes that row (`members.ts:64-67`, D9) — so the step destroys
the link the argument depends on, the person reads as **unclaimed**, and the invite
path reopens. That path includes `deliver: 'link'` (D22) and the OPEN bearer-token
invite (D24), under which whoever opens the link **becomes the taken-down person in
the tree.**

**So the invite guard keys on the `takedown` row, not on a membership column.**
`_sendInvite`, `acceptInvite` and `acceptOpenInvite` refuse a person with a live
takedown. Unlike the fuzzy re-add name warning (§4.3), this is a **hard refusal** —
it is an exact id match, not a name guess.

### 3.4 Session revocation diverges from `_removeMember`, knowingly

`revokeAllSessions` ends sessions in **every** tree — sessions carry no tenant
(**D16**, and `members.ts:83-85` acknowledges it in a comment). On the takedown path:

- No memberships remain for that account → revoke everything. The session protects
  nothing.
- Memberships remain elsewhere → **leave them alone.** Access to this tree is already
  gone; membership resolves per request.

`_removeMember` still revokes unconditionally. **This inconsistency is deliberate and
must be recorded at both call sites and in D16's row** — being signed out of an
unrelated family's tree as a side effect of exercising a privacy right is a real, if
small, harm, and undocumented inconsistencies are how this repo's docs go stale.

### 3.5 Reversal is a paired action, and the refusal is server-side

Undo's `WHITELIST` (`undo.ts:37-72`) covers `person`, `person_name`, `family_union`,
`child_link`, `event`, `story` — **not** `contact_method`, **not** `membership`. So a
takedown cannot be one atomic undo through Activity, and left alone the existing
person-level Undo button would restore the person while contacts stayed suppressed
and membership stayed gone: a **silent partial restore**.

**This is not fixed by extending the WHITELIST**, for two independent reasons:
`contact_method` revisions are written with `redact: true`
(`repos/contacts.ts:139-145, 215-220`), so their old values are `NULL` and undo has
nothing to restore from; and putting `membership` in the WHITELIST would make the
Activity feed's Undo button a **privilege-granting operation**.

⚠ **The first draft closed this with `isUndoOffered`, which is insufficient (C9).**
That predicate governs the **Activity feed only**. The button that actually restores
a removed person lives on the details page, built straight from `findRemovalRevision`
(`details/page.tsx:29-34`, rendered at `:96-104`), which never consults it — and
`undoRevisionAction` is an independently reachable POST (D2). `isUndoOffered` is also
a **pure synchronous predicate** over three fields; knowing "this group is a
takedown" requires a database read, so satisfying it as drafted would either break
the pure-predicate convention AGENTS.md asks to preserve or need a flag plumbed
through `RevisionSummary`.

**So the refusal goes in `_undoRevision` / `_undoRevisionGroup`, server-side** — the
same place D2's role gate went on 2026-08-18. A `person.deleted_at` revision whose
`group_id` matches a live `takedown` row cannot be undone, by any surface, ever.
Hiding it in Activity and swapping the details-page button then become presentation
rather than the guarantee.

**`retractTakedown`** is the sanctioned reversal: curator-only, it un-suppresses
exactly the contacts recorded under the cascade's `group_id` (§3.1), restores the
person **unless it recorded that they were already soft-deleted**, and sets
`retracted_at`. It does **not** restore the membership — re-granting access is an
invite, not an undo.

**Open:** whether `retractTakedown`'s own revisions are undoable. If they are, a
curator can undo half a retraction and re-hide the person with contacts left visible.
The spec's position is that they should not be, by the same `group_id` rule.

### 3.6 The read paths, which is where "removed" is actually delivered

C1 is the finding that reshaped this spec. Suppressing rows is not enough, because
three read paths deliberately ignore `deleted_at`:

| Path | Why it is unfiltered today | Under a live takedown |
|---|---|---|
| `getPersonBundleForDetails` (`profile.ts:499`), used by `details/page.tsx:59,114` | So the "Removed — Undo?" banner can render the record behind it | Page becomes **CURATOR-only**; renders the takedown banner and the retract control **alone** — no name in the header (`:91`), no facts, no stories, no memories |
| `cardFor` (`union.ts:26-38`), used by `union/[id]/page.tsx:34` | Deliberate, so a union page still names a removed partner | Name omitted from the `<h1>` |
| `listForTenant` join (`invites/repo.ts:180-183`), rendered at `invites/page.tsx:173` | No liveness check was ever needed | Name omitted from the "As" column |
| `storyRepo.listForPerson` (`stories.ts:23-31`) | Filters `story.deletedAt` only, never `person.deletedAt` | Filtered by person liveness |

**Each of these is deliberately unfiltered and carries a comment saying why, so none
of them can take a blanket liveness filter without breaking ordinary soft-delete
behaviour.** Each needs a *takedown-aware* exception: still render for an ordinary
removal, refuse for a live takedown. That is the difference between a one-line
predicate and a real change, and it means takedown state must be readable from those
paths.

Also curator-visible and unresolved: `activity/page.tsx:65-67` filters only on
`recordExists`, and `undo.ts:281-286` stringifies `old_value`/`new_value` straight
from jsonb — so `Given name: Anna → Anne` renders for a taken-down person
indefinitely. Curator-only, so it is disclosure to the person who performed the
takedown, but it is the reason the `/privacy` copy says the internal change log
retains the name.

**Not affected, verified:** the GEDCOM export is safe — `export.ts:65,99,138-157`
drives everything off live `snap.persons`, even though `snapshot.ts:20,22` hands out
unfiltered names and child links. That safety rests on id-map discipline in
`export.ts` and **is covered by no test**; §6.1 adds one. `getFamilyGraph`,
`traversal.ts`, `listPeople`, the add-relative picker and every API route are clean,
and there is no search feature.

### 3.7 Write guards still see the removed person

`family.ts:279-283` refuses *"That family already has two parents recorded"* when one
of those parents is the invisible taken-down person, and `:355-358` refuses *"They
are already recorded as this person's partner"* against a partner nobody can see. A
surviving spouse's curator gets an unexplainable refusal loop shaped by someone the
UI insists is gone.

**Open decision, deliberately not made here:** either the takedown vacates the union
slot — which needs a pass over the marriage invariant (`assertMarriageAllowedOn`) and
is real work — or the refusal messages become explainable without naming the person.
Silence makes the first post-takedown remarriage a support ticket.

### 3.8 The intake record — added 2026-08-18 when the owner answered §8.2

**`takedown.requested_at` is a date the curator types after the fact.** Nothing
distinguishes a request honoured in one day from one honoured in a year, which is why
§8 called the 30-day SLA unmeasurable "either way". The answer to §8.2 keeps the
curator as judge and actor and adds the one thing that makes any timing claim
checkable: **a row created when the request arrives, not when it is honoured.**

```
takedown_request
  id             uuid pk
  tenant_id      uuid        -- NULLABLE, and that is the point; see below
  received_at    timestamptz not null   -- server clock, not typed by anyone
  passed_at      timestamptz            -- when the curator was told
  passed_by      uuid                   -- the operator who told them
  closed_at      timestamptz            -- honoured, withdrawn, or refused
  closed_reason  enum                   -- HONOURED | WITHDRAWN | REFUSED | UNREACHABLE
  takedown_id    uuid                   -- nullable FK, set if a cascade ran
  subject_note   text                   -- what arrived, minimised; see the warning
```

**`tenant_id` is nullable and the row is operator-scoped, not tenant-scoped.** This is
the one place in the schema that breaks the house RLS pattern, and it has to: a request
arrives from a stranger by email naming a tree that the operator must then *identify*.
There is no tenant context at the moment of arrival. Consequences that must be built,
not assumed:

- It is **not** reachable from the app's tenant-scoped surfaces, and no curator sees
  it. Populated and read by the owner, off-app, in the same posture as the purge
  runbook — a table plus a documented procedure, not a UI. Building an operator UI for
  it means cross-tenant reads, which §7 rules out.
- `subject_note` carries the same hazard §8.3 found in `identity_note`, arriving one
  step earlier and from an untrusted sender. The runbook records what to keep — enough
  to route the request — and that the original correspondence lives in the mail system
  under its own retention, not copied here.
- A request that never reaches a curator still closes, as `UNREACHABLE`. A schema in
  which the honest outcome has no representation collects lies.

**What this does and does not buy.** It makes "we pass your request within 7 days"
measurable, and it makes an unanswered request visible instead of forgotten. It does
**not** make the curator act, and it does not give the operator a way to act for them
— §7 still denies the cross-tenant search that would require. Q5's *"owner is the
backstop"* therefore remains **unbuilt and now explicitly so**: the backstop's
precondition is cross-tenant takedown, which is out of scope here, and the published
copy no longer implies otherwise.

## 4. Surfaces

### 4.1 `/privacy` — a real public page

There are exactly three public routes today (`/`, `/login`, `/invite/accept`), and
**nothing under `src/app/` renders the words "Terms" or "Privacy"**. Meanwhile
`consent.ts` records agreement to `privacy: '2026-08-17'`. The consent record exists;
the document does not.

⚠ **Two of the three sentences this paragraph originally listed were withdrawn by the
owner's §8 answers on 2026-08-18.** It read: *"the removal contact address; **within
30 days** (Q5); the single-tenant scope sentence (Q6); **removed from all backups
within 12 months** (Q7)."* The 30-day SLA and the backups sentence are both replaced
below; the contact address and the single-tenant sentence stand. The Q1 wording is
unchanged and remains the load-bearing paragraph:

> Removing you takes your record off the family tree: your profile, your contact
> details, and your place in the tree. Your name remains in this tree's internal
> change log, which only its curators can see.

Never "erased". Never "deleted forever".

**Backups (§8.1, answered).** The published sentence is per-copy, not per-person:

> Backup copies containing your removed record are deleted within 12 months of the
> backup being taken.

This is true and deliverable under suppression, and it is **weaker than it sounds** —
because the live database keeps the record, every nightly dump taken *after* your
removal contains it too, and the rolling window never stops containing you. Saying so
plainly is the point. The published copy must not imply that a date exists after which
no copy exists; only the owner purge (§5.3) makes that true, and Q1 keeps the purge a
per-request escalation. The copy also states that the hosting provider takes its own
database backups on its own schedule, outside this application's control — Railway's
managed Postgres backups and PITR cannot be enumerated or pruned by any code in this
repo, and omitting them would make the sentence false by silence.

**No sentence about backups ships before the prune is proven.** The 30-day nightly
prune has never deleted anything (§8.1's measurement: nothing in the bucket is older
than 12 days), so the code path backing this promise is unexercised in production. See
§5.2 — the seeded-object exercise gates the copy, not the other way round.

**The timing sentence (§8.2, answered)** promises only what the operator controls:

> We will pass your request to the curator of that tree within 7 days. The curator
> decides and acts; this site cannot remove a record from a tree on their behalf.

The 30-day figure does not appear on `/privacy`. Q5's **30 days** survives as the
curator-facing target — it belongs in the curator documentation and in the intake
acknowledgement, not in a global promise made on behalf of strangers. §3.8 is the
record that makes even the 7 days measurable.

⚠ **Consent: the first draft's remedy did nothing (C5).** It said publishing
`/privacy` means bumping `CURRENT_CONSENT_VERSIONS.privacy` so members are
"re-asked". **There is no consent UI to re-ask them with.**
`recordConsentIfNeeded` (`consent.ts:55-88`) is called unconditionally inside three
auth callbacks and **silently INSERTs** the missing pair. Nobody is asked anything.
Bumping the version therefore writes a *second* row asserting agreement to text still
never shown — reproducing the exact untrue record the paragraph exists to prevent,
one version later, in a table `consent.ts` itself calls evidence.

**So a consent surface is a prerequisite, not a version bump.** Ship `/privacy`
together with something that presents the document and blocks on acknowledgement — or
at minimum a link plus an explicit "continuing means you agree" at the point of
sign-in — and bump the version in that same change. Leaving the version alone is
better than bumping it without a surface.

(`login/page.tsx:12` does render *"your agreement to the terms"* on the
`?error=consent` path — lowercase, and the only such string in `src/app/`. The first
draft's "nothing renders the words Terms or Privacy" was overstated; C11.)

**And the frame the whole feature needs stating plainly:** consent is per-**account**,
and the people this feature exists for **have no account**. Three consent rows do not
cover 29 third parties whose names, dates and addresses are in the tree. The takedown
is the only thing standing in for consent for those people, which is exactly why the
published copy has to be true.

### 4.2 One entry point, and the dialog asks why

`DangerZone.tsx` already renders *"Remove from the tree"* → `softDeletePersonAction`.
It keeps that single affordance; the confirm dialog asks the reason:

- **"A duplicate, or a mistake"** → today's plain soft delete, unchanged.
- **"They asked to be removed"** → collects `requested_at`, `verification_method`
  and the optional `verification_ref` (§3.1), and runs the cascade.

⚠ **`requested_at` is still typed by the curator, and §3.8 does not change that.** The
intake row is operator-scoped and no curator can see it (§3.8), so the dialog cannot
pre-fill from it and must not pretend to. The two records measure different things:
the intake row measures **the operator's 7 days**, `takedown.requested_at` measures
what the curator believes about a conversation the operator never saw. Joining them is
possible only off-app, by the owner, and only when both happen to exist — which is why
§8.2's answer scopes the published promise to the operator's half.

One entry point so a curator cannot pick the wrong tool by not knowing the other
exists — and the reason is captured at the only moment anyone actually knows it.

**Three implementation facts the first draft glossed:** `DangerZone` is mounted
**twice** (`person/[id]/page.tsx:221` and `details/page.tsx:167`), so "one entry
point" means one *component*, changed once, appearing in two places. Its confirm is
`window.confirm` (`DangerZone.tsx:31-34`), which cannot collect `requested_at` and
the verification fields — that is a new modal client component, and there is no
component-test harness for it (§6.2). And `DangerZone` has **no role gate**, so
without one a MEMBER would see the "They asked to be removed" branch and receive an
`ActionError` from the server — a UI offering a path the server refuses. Its inline
comment about undo being available "from any member's Activity view" is also stale
post-D2 and must be corrected in the same pass.

### 4.3 The re-add warning

When a curator enters a name matching a live `takedown` row, a **non-blocking**
warning: *"Someone by this name asked to be removed from this tree."* Non-blocking on
purpose — name matching is fuzzy and cousins share names constantly. It informs; it
does not refuse. (The *hard* refusal is on the invite path, §3.3, where the match is
an exact id.)

⚠ **This surface is member-visible, so the warning text must disclose nothing.**
`person.ts` and `family.ts` carry no role checks at all (D1 — `grep -c ctx.role`
returns 0 for both), so `/person/new` and `/person/[id]/add/[relation]` are MEMBER
surfaces. Telling a member "someone by this name asked to be removed" contradicts
Q3's answer that the takedown record is **curator-visible**. Either curator-gate
those surfaces — which reverses the 2026-08-14 open-editing decision and is out of
scope here — or word the warning so it reveals nothing: *"Check with a curator before
adding this name."*

### 4.4 The removal banner

For a taken-down person, the details-page banner names the takedown rather than the
bare revision, and offers `retractTakedown` in place of the suppressed Undo button.

---

## 5. Retention, and the guarantee that is checked in CI but not in production

### 5.1 The append-only guarantee — corrected, and the mechanism replaced

⚠ **The first draft asserted "the `revision_no_update` trigger is verified by nothing
automated, ever" and made a daily production cron a prerequisite for the purge
runbook. Both halves were wrong (C2, C6).**

**The claim.** `tests/repos-revisions.test.ts:156-164` asserts that
`UPDATE revision SET reason = 'tamper'` raises `/append-only/`, run **as admin** — so
the `REVOKE UPDATE ... FROM app_rw` at `0001_rls.sql:34` is not in play and the
string can only come from `forbid_revision_mutation()` via the trigger. It runs in CI
on every push and PR. Sibling triggers are covered more completely still:
`tests/consent.test.ts:93-99` and `tests/contact-access-table.test.ts:50-59` each
assert **both** UPDATE and DELETE are refused.

The narrower true statement, which is what this section needs: **nothing automated
verifies the trigger on the *production* database.** The vitest assertion proves the
migration creates a working trigger in a freshly migrated test DB. It cannot detect
one dropped in production and never restored.

**The mechanism.** That gap does not call for a daily cron:

- **The purge must not create the hazard.** DDL in Postgres is **transactional**. A
  purge written as one `BEGIN; DROP TRIGGER …; DELETE …; CREATE TRIGGER …; <verify
  pg_trigger>; COMMIT;` cannot leave the trigger off — a crash, a dropped connection,
  or a failed verification rolls the DROP back with everything else.
  `ALTER TABLE … DISABLE TRIGGER` is transactional too, and
  `SET LOCAL session_replication_role = 'replica'` bypasses the trigger with no DDL
  at all and expires with the transaction. Design the procedure so "silently left
  off" is **unreachable**, and the monitoring question dissolves.
- **A "bites" test beats an "exists" check.** A trigger recreated with the wrong event
  list, or with a hollowed-out function body, passes an existence check and fails a
  test that actually attempts the write.
- **The only host for a daily check is the unmonitored `backup` cron** — autodeploy
  off, no alerting, no dead-man switch (`DEFERRALS-single-user.md:263-264`). That is
  the same lapse-prone manual check this section was criticising, one indirection
  further from anyone's attention, wearing the appearance of coverage.
- **Frequency does not match the hazard.** Only a purge drops the trigger, and a purge
  may run twice a year.

**So, in order, and none of it gates the default suppress path:**

1. Extend the existing test to assert **DELETE** is refused as well as UPDATE, matching
   the consent and contact_access tests. Today, no infrastructure.
2. One line in `checkAppendOnlyGrants` (`restore-drill.ts:129-142`) asserting the
   trigger survived the restore — same runner, same quarterly schedule, same log, and
   it earns its keep by also validating the dump.
3. The purge script's own transactional drop / delete / recreate / verify (§5.3).

**The prerequisite is withdrawn.** A daily production assertion may still be worth
having, but it lands in parallel rather than as a gate — and it needs an alert first,
or it is theatre.

### 5.2 The weekly prune

`backups/weekly/` is never pruned, and `backup-nightly.ts:101-107` says so in its own
words: *"do not read the absence of a prune as a considered retention policy."* Q7
decides it. One block at **12 months**, mirroring the 30-day nightly cutoff at
`:108-114`.

Future weekly GEDCOMs already exclude removed people —
`gedcom/snapshot.ts:19` filters `isNull(person.deletedAt)` — so the exports
self-heal going forward and only the existing stamps need to age out.

**⚠ Added 2026-08-18: the prune must be proven before any copy depends on it.** The
existing 30-day block (`backup-nightly.ts:108-114`) has **never deleted an object** —
§8.1's measurement found nothing in the bucket older than 12 days, so the `if
(obj.lastModified.getTime() < cutoff)` branch and the `deleteR2` call beneath it have
not once executed in production. A second block copied from it inherits an unexercised
path *and* backs a published sentence (§4.1).

So the task is not "add a 12-month block". It is:

1. **Seed an object with an old `lastModified` under a scratch prefix** and run the
   prune against it. R2 sets `lastModified` on write, so "old" must come from an
   object written earlier or from an injected clock — the exercise has to establish
   which is possible before it can claim to have run. `backups/drill-scratch/` is
   empty (§8.1) and is the right place; it must not touch a real backup prefix.
2. **Watch the right thing fail.** Per `mutation-first-tests`: break the comparison
   (flip `<` to `>`) and confirm the check goes red. A prune test that passes against
   a bucket where nothing is old enough to delete is asserting nothing, which is
   precisely the state production is in today.
3. **Only then** does §4.1's per-copy sentence ship.

`listR2`'s un-paginated 1000-key hazard stays deferred (§8.1 item 3): `IsTruncated` is
false on every prefix, and at four objects a Sunday the weekly prefix has years. Fix it
when it is fixed, not before — but the deferral is now written down rather than
unnoticed.

### 5.3 `docs/runbooks/takedown-purge.md`

Owner-only, off-app, per request. Back up first, drop the trigger, purge, recreate,
**verify the trigger is back**. Two different operations, on two different kinds of
row:

| Rows | Operation | Why |
|---|---|---|
| About them — their person, names, events, contacts, stories | `DELETE` | These records are about the person who asked to be forgotten. |
| Their edits to **other people's** records | `UPDATE changed_by = NULL` | The edit happened, and the record of it belongs to the person edited. Deleting these would destroy someone else's change history as collateral. |

**Three row classes the two-row table misses**, each found in review and each likely
to survive a purge written literally from it:

- **Revisions about *other* records whose jsonb payload names them** —
  `family_union` partner-slot changes, `child_link` rows, invite-era rows. These are
  neither "about them" by `record_id` nor "authored by them", and D11's whole reason
  for the purge existing is the person's **name** in `revision`.
- **`contact_access`.** Verified as D7 describes: one INSERT (`contacts.ts:161-163`),
  zero SELECTs, append-only by trigger and grant (`0012_contact_access.sql:16-33`).
  It stores `(tenant, contact_id, viewer_id, revealed_at)` — **no value, no hash, no
  person id** — so as an exposure it is mild, and it is the only record of who read
  the person's contacts before they asked to be forgotten. But its rows are **FK'd to
  `contact_method` ids the purge intends to `DELETE`**, so the runbook hits a
  foreign-key error mid-purge unless it breaks that FK first. Keep the rows; say so.
- **The `takedown` row itself, and the account tables.** `session`, `magic_link`,
  `consent`, `rate_limit_hit` (raw email addresses, no RLS) and `invite` all hold
  identifying data on a subject who had an account. Each needs an explicit keep-or-
  delete decision rather than silence. **The `takedown` row is no longer optional to
  decide:** §8.3's answer gives `takedown.person_id` `ON DELETE RESTRICT`, so a purge
  written without a decision here **fails on a foreign key** rather than quietly doing
  the wrong thing. That is the intent — the same posture as `contact_access` above.
  Note what the row still holds after the purge: a `verification_method`, a
  `honoured_at`, and a `person_id` pointing at nothing. It is the last assertion the
  person existed, which is an argument both for keeping it and for deleting it, and
  the runbook has to say which and why.

**The irony has to be written down.** NULLing `changed_by` deliberately recreates the
"Unknown" author state that `docs/OPS-unattributed-revisions-2026-08-18.md` exists to
explain and that the 2026-08-18 refactor eliminated. Add a **third row** to that
file's NULL-population table recording this population as intentional, or the next
reader will conclude the bug came back. (That table already holds three rows, so this
is its **fourth** — the first draft said third; C10.)

The runbook must also state plainly: this breaks undo for the affected rows, and the
person remains in any backup taken before the purge.

---

## 6. Verification

### 6.1 Testable in vitest

Each test names the mutation it must catch, per `mutation-first-tests`.

| Test | Mutation it catches |
|---|---|
| The cascade's transactional steps (1-6; step 7 is post-commit by construction, §3.2) | **The contact-suppression step dropped.** The gap §2.6 exists to close, and silent otherwise: the person page 404s either way and nothing visible changes. |
| Self-takedown and last-curator branches | The skip becoming a silent no-op rather than a reported one. |
| Suppression reaches a `SELF` contact the curator cannot read | Switching `_listForPersonUnfiltered` → `listForPerson`, leaving a private contact live for exactly the people most likely to want it gone. |
| Curator gate | The gate removed — a MEMBER completing a takedown. |
| `retractTakedown` restores person + contacts, **not** membership | Membership restored, silently re-granting access. |
| Conditional session revocation | Reverting to unconditional. **Requires a fixture where the account is in two tenants**, or the test cannot distinguish the two behaviours. |
| `isUndoOffered` false for a takedown group | Returning true — the silent partial restore of §3.5. |
| Re-add name match; 12-month prune cutoff | Pure predicates; cheap, and boundary cases belong on the cutoff. |
| **No membership** is the ordinary path, not an error | Reusing `_removeMember` wholesale, which throws for a non-member and rolls back the suppression — the C7 defect, affecting ~29 of 32 production people. |
| Read paths refuse under a live takedown (§3.6) | Any one of the four reverting to unfiltered. Needs a **member** viewer in the fixture: a curator-only test cannot see the leak, since the whole finding is that MEMBERs can. |
| The undo refusal lives in `_undoRevision`, not the feed | Moving it back to `isUndoOffered` — the details-page button and the direct POST both bypass that (C9). |
| `retractTakedown` un-suppresses only this cascade's contacts | Un-suppressing all of the person's suppressed contacts, resurrecting ones removed months earlier for unrelated reasons (C8). Fixture needs a contact suppressed **before** the takedown. |
| Invite paths refuse a person under live takedown | The guard keyed on `linkedPersonId`, which the cascade deletes (C3) — so the test must run **after** the membership step, or it passes against a link that no longer exists. |
| GEDCOM export omits a taken-down person | Currently covered by **no test at all**; `snapshot.ts:20,22` hands out unfiltered names and child links and only `export.ts`'s id-map discipline keeps them out. |
| `verification_ref` rejects a narrative (length constraint bites) | The constraint dropped or written as advisory, letting the free-text `identity_note` §8.3 withdrew return under a new name. |
| The weekly prune deletes an object past the cutoff and spares one inside it | **The cutoff comparison inverted, or the delete never reached.** Both boundaries, because the existing 30-day block has never executed either branch in production (§5.2). This is a scripts-level exercise against a seeded scratch object, not a unit test of a pure function — and per §5.2 it is not done until flipping `<` to `>` has been watched to go red. |

### 6.2 Not testable, and not claimed

The confirm dialog, `/privacy`, and the removal banner are client surfaces. **There
is no component-test harness** — vitest only, no jsdom, no Testing Library, no
Playwright. These get `docs/QA-takedown.md` in the shape of `QA-invites.md`, and it
reads *"written, not yet run"* until someone runs it. It does not say "verified".

### 6.3 The purge is rehearsed, not tested

It cannot be exercised against production. The restore drill already stands up a
scratch database from a real dump, so the runbook's steps get walked there once and
the drill log records that they were — converting "a procedure someone wrote" into
"a procedure someone has performed". For a step whose failure mode is silently
leaving the append-only trigger off, that difference is the whole point.

---

## 7. Deliberately not in this spec

- **Export on request (DSAR).** `admin-panel-design.md` §13.1's other half. It has
  its own hard question — what does "your data" mean when the record is a family
  graph containing other people? Bundling it would delay the takedown, which is what
  gates Task 9.
- **Self-serve account deletion** (§13.6). Different subject: an account, not a
  person in a tree.
- **Operator-wide cross-tenant takedown.** Q6 answered no. It needs cross-tenant
  search, which is the most dangerous thing an operator panel can hold.
- **Closing D1** (any MEMBER may soft-delete a person). Considered at Q5 and declined
  — D1 was resolved on 2026-08-14 as a deliberate product decision that open editing
  stands, and reversing it is not this spec's business.
- **A `NOT NULL` on `revision.changed_by`.** Permanently impossible; see
  `src/lib/db/repos/actor.ts` and `OPS-unattributed-revisions-2026-08-18.md`.

---

## 8. ANSWERED by the owner, 2026-08-18 — was "open, needs an owner decision"

Review surfaced three commitments the first draft made on the owner's behalf without
asking. They were recorded as open rather than answered, because guessing at them is
how the first draft got C1 and C5 wrong.

**All three were put to the owner on 2026-08-18 and answered.** The bodies below are
kept unedited — they are the evidence the decisions were made against, including the
bucket measurement — and each now opens with the answer. The consequences are written
into the design sections rather than left here:

| # | Answer | Where it went |
|---|---|---|
| 8.1 | **The weaker, true, per-copy sentence.** *"Backup copies containing your removed record are deleted within 12 months of the backup being taken."* Plus an explicit line that the hosting provider's own database backups are outside this application's control. **No backup sentence ships until the prune is proven against a seeded old object** — the 30-day block has never deleted anything, so the path the promise rests on is unexercised. | §4.1 (copy), §5.2 (the proof), §1 Q7 (amended) |
| 8.2 | **Scope the promise to what the operator controls, and build the intake.** `/privacy` promises to pass the request to the tree's curator within **7 days** and says plainly that this site cannot act on the curator's behalf. The **30 days stays as the curator-facing target**, not a global one. A `takedown_request` row is created when the request **arrives**, making the clock measurable. Q5's "owner is the backstop" is **withdrawn as unbuilt** — the backstop needs the cross-tenant takedown §7 excludes, and saying so is better than implying a capability that does not exist. | New §3.8, §4.1 (copy), §1 Q5 (amended) |
| 8.3 | **A bounded `verification_method` enum plus a nullable `verification_ref`** — a ticket id, a message id, a date; never a narrative, with a length constraint making that structural. `identity_note text not null` is withdrawn. `takedown.person_id` takes **`ON DELETE RESTRICT`** deliberately, so the purge runbook must make the takedown row an explicit decided step rather than a silent cascade casualty. | §3.1 (rewritten), §4.2, §5.3 |

**What did not change.** Q1 (suppress, not erase) and its wording; Q3 (no tombstone);
Q6 (no cross-tenant propagation); §7's exclusions, including operator-wide takedown.
The answers narrow what is *published*; none of them narrows the cascade.

**Build order, confirmed with the owner the same day.** Three branches, in this order,
and this spec's implementation plan covers **the first only**:

1. The takedown action + the §3.6 read-path gating + retraction + the server-side undo
   refusal (§3.5). The machinery, before any promise about it.
2. `/privacy` **with a consent surface** — not a version bump, which C5 shows does
   nothing but re-record silently. Carries the §8.1 and §8.2 copy, gated on §5.2.
3. `docs/runbooks/takedown-purge.md` (§5.3), last, because it depends on decisions the
   first branch surfaces.

---

**The original three sections follow, unedited.**

**8.1 ANSWERED — the per-copy sentence; see the table above. The published backup sentence is not deliverable as written.** *"Removed from
all backups within 12 months"* reads as *"after 12 months no copy exists."* That is
only true if the owner purge is run, because **suppression means the live database
keeps the record forever and `pg_dump` is unfiltered** (`backup-nightly.ts:83-85` —
no `--exclude-table`, no masking). Every nightly dump from now on contains them; each
individual dump ages out in 30 days, but the rolling window never stops containing
them. Unaccounted for entirely: Railway's own managed Postgres backups and PITR,
which no code in this repo can enumerate or prune. Two candidate sentences:

- *"Backup copies containing your removed record are deleted within 12 months of the
  backup being taken"* — true, deliverable, and weaker than it sounds.
- The stronger claim, available only if the purge becomes routine rather than
  exceptional — which contradicts Q1's answer that it is a per-request escalation.

Related and also unstated: invite emails carry the person's name into Resend's
storage (`email/invite-mail.ts:31-49`), and `mailer.ts:41` logs a subject line
containing it into Railway's log retention.

**Measured 2026-08-18** (read-only probe against `family-tree-backups`, via
`railway run --service backup`), because "check the dashboard" was too vague to
act on:

| Prefix | Objects | Age range | Truncated |
|---|---|---|---|
| `backups/nightly/` | 13 | 1–12 days | no |
| `backups/weekly/` | 4 | 3–10 days | no |
| `backups/drill-scratch/` | 0 | — | no |

Three things follow, and the first is the one that matters:

1. **The 30-day nightly prune has never deleted anything.** Nothing in the bucket
   is older than 12 days, so the cutoff has never been reached. Its correctness is
   therefore **completely unverified in production**, and the first real exercise is
   roughly 18 days away. The R2-versioning worry is not currently causing damage —
   but nothing has yet demonstrated the prune works either, and the 12-month weekly
   prune this spec adds would inherit the same untested code path.
2. **The repo genuinely cannot settle versioning by API**, which is worth knowing
   before someone else tries: `GetBucketVersioning` returns **AccessDenied** (the
   token lacks bucket-configuration scope) and `ListObjectVersions` returns
   **NotImplemented** — R2 does not implement that S3 operation at all. So the
   Cloudflare dashboard is not a lazy suggestion, it is the only route.
3. **`listR2`'s un-paginated 1000-key hazard is not live yet** (`IsTruncated=false`
   on every prefix), and at 4 objects per Sunday the weekly prefix has years before
   it is. Worth fixing with the prune, not before it.

**8.2 ANSWERED — scoped to 7 days-to-curator, plus the §3.8 intake row. The 30-day SLA is published on behalf of people the operator cannot compel.**
Q4/Q5 make the tenant's **curator** both judge and actor, and §7 rules out
operator-wide cross-tenant takedown. But `/privacy` is a **global public route**
carrying one contact address and one SLA. Once open signup ships — which this spec
gates — that page promises, on behalf of every stranger who creates a tenant, an
action only that stranger can perform, while §7 denies the operator the cross-tenant
search that would let them even find the record. Q5's "owner is the backstop" has no
route through which to be one. Either scope the sentence to what the operator
controls (*"we will pass your request to the tree's curator within N days and act
ourselves if they do not"*) and build that backstop, or keep §7 and publish no
site-wide SLA.

There is also no intake: no request row, no acknowledgement, no reminder, no
measurement. `takedown.requested_at` is a date the curator types **after** the fact,
so nothing distinguishes a request honoured in one day from one honoured in a year. A
minimal intake record — created when the request **arrives**, not when it is honoured
— is what makes "within 30 days" measurable at all.

And Q4's rule that no unauthenticated endpoint may confirm whether a person is in a
tree is enforced against code but not against the process it hands the work to:
answering *"am I in your tree?"* by email is that same confirmation, made by a human
with no rule to follow.

**8.3 ANSWERED — `verification_method` enum + optional `verification_ref`, and `ON DELETE RESTRICT`; see §3.1. The `takedown` row is itself a privacy artifact.** `identity_note text not
null` — "how the curator judged it was really them" — invites *"she emailed from
k…@gmail, matched the phone on file, sent a photo of her licence."* That is **new,
more sensitive identifying data, created by the act of forgetting**, stored
indefinitely, in every nightly dump in the clear, with no stated read gate, and after
a full purge it is the only surviving assertion that this person ever existed. The
recommendation is a bounded `verification_method` enum plus an optional out-of-band
reference (a ticket id, not a narrative) — but the owner should choose, since it
trades evidentiary value against exactly the harm the feature exists to reduce.

Also unspecified: `takedown.person_id`'s `ON DELETE` behaviour. As written it will
either block the purge's `DELETE FROM person` or cascade the takedown row away.
