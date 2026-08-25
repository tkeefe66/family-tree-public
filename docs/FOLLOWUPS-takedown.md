# Takedown / erasure — the decision, and what it collides with

**Decision, 2026-08-18, by the owner:** when a person in the tree asks to be
taken off it, **we remove them from the tree.**

That is the product answer, recorded verbatim because it was given in four
words and everything below is the consequence of it rather than a
re-litigation of it. It settles the question `docs/superpowers/specs/2026-08-17-admin-panel-design.md`
§13.1 called "the decision this spec is least comfortable with", and it is the
gate on opening public signup.

**It does not yet settle HOW**, and the how is not a formality — see the
collision immediately below. Whoever picks this up should run
`superpowers:brainstorming` with the owner against the open questions at the
bottom before writing a spec.

---

## The collision: "remove" and "erase" are different operations here

Only one of them is buildable by the app today.

`revision` is append-only by trigger **and** by grant. `revision_no_update` is a
row-level `BEFORE UPDATE OR DELETE` trigger (`drizzle/0001_rls.sql:30-31`) and
`app_rw` holds `INSERT, SELECT` only (`:34`). So:

| Operation | Buildable by the app? |
|---|---|
| Stop showing a person in the tree, their profile, and their contact rows | **Yes** — this is ordinary soft delete / suppression, the house convention |
| Remove their name from the audit history | **No.** Nothing the app runs can touch `revision` |

This is already registered as **D11** in `docs/DEFERRALS-single-user.md`:
*"A removed member's name stays in `revision`, which the append-only trigger
makes unremovable by the app."* D11's own note records the escape hatch — the
**owner** can drop the trigger and purge, because the trigger does fire for the
owner role and does not fire on `TRUNCATE` (see D18's correction, which walks
this precisely). That is a manual, owner-only, off-app operation.

**So the decision as stated is implementable, but "removed" will mean
"suppressed everywhere a human looks" and NOT "erased from the record", unless
the owner chooses to add a manual purge step.** Anyone who builds a "remove me"
button and describes it to the requester as erasure will be making a promise
the database refuses to keep — which is precisely the failure mode
`src/app/(authed)/t/[slug]/members/role-label.ts` was written to stop, and which
`_undoRevision` had to be gated to honour on 2026-08-18.

Decide which word the UI uses, and make it the true one.

---

## Why this cannot be answered by analogy to member removal

Removing a **member** ends someone's access. Removing a **person** deletes a
node other rows point at. They are unrelated problems and the existing
`removeMember` is not a template.

Specifically, a person in this tree is load-bearing:

- **A removed parent still links two generations.** `child_link` rows reference
  them. Suppressing the node without deciding what happens to the edges either
  severs a family into disconnected components or leaves a visible hole
  captioned with their relationships.
- **Their name appears in other people's records.** The tree page renders
  "Child of X and Y" beneath descendants (confirmed on the live page,
  2026-08-18). Suppressing X does not by itself blank those captions.
- **`family_union` rows name them as a partner**, and the marriage invariant
  (`assertMarriageAllowedOn`) has opinions about unions that lose a side.
- **Their `contact_method` rows** are separately gated by `visibility` and
  separately encrypted; `contact_access` logs reads and is itself append-only.
- **`person_name` carries several rows per person**, including maiden names.

None of this argues against the decision. It argues that "remove them" needs a
defined blast radius before it is code.

---

## Open questions for the brainstorm

Ordered so the answers cascade. The owner's answers matter more than the
implementer's.

1. **Suppress or erase?** Per the collision above. If erase, the manual purge
   becomes part of the documented procedure and the restore drill has to
   account for backups that still contain the person.
2. **What happens to the edges?** Does a removed parent leave their children
   parentless, or does the tree re-link around them, or does it show an
   anonymised placeholder ("a parent, removed at their request")?
3. **What do other members see?** Silent disappearance, a tombstone, or an
   Activity entry? Note that an Activity entry naming the removal is itself a
   new `revision` row about the person who asked to be forgotten.
4. **Who can ask, and how do they prove it's them?** Most people in this tree
   hold no account, so there is no session to authenticate against. This is the
   hardest question and it has no existing machinery at all.
5. **Who executes it, and how fast?** Curator, owner, or an operator route in
   the admin panel? A stated response time is a commitment.
6. **Does it propagate across tenants?** Once public signup exists the same
   human may appear in several unrelated trees. A request to one curator is
   almost certainly not consent to remain in the others, and nothing today
   correlates a person across tenants.
7. **What about the backups?** `backups/weekly/<stamp>/<slug>.ged` in R2 keeps
   copies. Removal from the live database does not reach them, and the restore
   drill would reintroduce the person.

## Related, already recorded

- **D11 / D18**, `docs/DEFERRALS-single-user.md` — the append-only mechanics and
  the owner's escape hatch, with a dated correction to an earlier overstatement.
- **D4** — a curator may suppress a `SELF` contact they cannot read, and it is
  not undoable from Activity. Adjacent shape.
- **D7** — `contact_access` is written and never read. If reveal logs become
  evidence in a takedown process, someone has to specify who reads them.
- **`src/lib/consent.ts`** — the consent RECORD shipped in P2 with nothing
  behind it, deliberately. Its header comment says so: *"A consent row with no
  honoured request behind it is theatre."* This file is the other half.

---

## Answered 2026-08-18 — see `docs/superpowers/specs/2026-08-18-takedown-design.md`

All seven questions above were worked through with the owner on 2026-08-18. The
answers and their consequences live in the spec; this section records only the
corrections this file needs, in place and dated, per the house convention.

**⚠ Three claims in "Why this cannot be answered by analogy to member removal"
did not survive checking against the code.** Each was read on 2026-08-18. They
are corrected here rather than deleted, because the pattern — a plausible
consequence reasoned out rather than verified — is the one this repo keeps
paying for.

1. **"A removed parent still links two generations… severs a family into
   disconnected components or leaves a visible hole."** **False.**
   `buildTreeUnions` (`src/lib/db/queries/profile.ts:538-568`) nulls only the
   slot whose person is invisible, and drops only children who are themselves
   invisible. The union survives with one empty slot and the children still
   attached. Nothing is severed and no hole is captioned.
2. **"The tree page renders 'Child of X and Y'… Suppressing X does not by
   itself blank those captions."** **False.** `TreeChart.tsx:214` filters nulls
   out of `parentNames`, so the caption silently becomes "Child of Y" the moment
   X is soft-deleted. The parenthetical "(confirmed on the live page,
   2026-08-18)" confirmed that the caption EXISTS, not that it survives a
   removal — a true observation supporting a false inference.
3. **"An Activity entry naming the removal is itself a new `revision` row about
   the person who asked to be forgotten"** (question 3). **Half true, and the
   half that matters is wrong.** The rows are written by `personRepo.softDelete`
   regardless of any feed, so they are not caused by choosing to show an entry.
   And the feed does not name the removed person: `activity/page.tsx:79-84`
   renders summary, time and actor only, and a removal summarises as
   `Removed by <actor>` (`undo.ts:367-374`).

**What the checking found instead**, and what the spec is actually built on:
`_softDeletePerson` (`src/lib/actions/person.ts:486-499`) is a **single-row
write** that cascades to nothing. A removed person's `contact_method` rows keep
`suppressed_at = null` — unreachable through the UI but still live, still
decryptable, and still in the tenant hash index. With **D5** (contact ids are
enumerable at `_updateContact`), "removed" today leaves their phone number
readable by any curator holding an id. That is the real defect, and none of the
three claims above pointed at it.

**Two further facts established while answering, worth keeping here:**

- **Cross-tenant propagation (question 6) is structurally impossible, not
  merely unbuilt.** `hashKey` derives per tenant
  (`src/lib/crypto/contact-crypto.ts:57-59`), so one phone number in two trees
  hashes differently. Propagation would require deliberately weakening that.
- **Nothing automated has ever verified the `revision_no_update` trigger.**
  `scripts/restore-drill.ts:131-138` checks the append-only *grants*, quarterly,
  against a restored copy; the trigger is confirmed only by "manual follow-up
  query" in the drill log (`docs/runbooks/restore-drill.md:346,351`). Since the
  owner purge in question 1's answer works by dropping that trigger, the spec
  makes a daily assertion a prerequisite for the purge runbook existing at all.

**⚠ Corrected 2026-08-18, later the same day — the correction block above ends with
a false claim of its own.** The final bullet reads *"Nothing automated has ever
verified the `revision_no_update` trigger… the spec makes a daily assertion a
prerequisite for the purge runbook existing at all."* Both halves are wrong, and the
spec's §0 records them as C2 and C6:

- **C2.** `tests/repos-revisions.test.ts:156-164` asserts `UPDATE revision` raises
  `/append-only/`, run **as admin** — so the `REVOKE UPDATE … FROM app_rw` at
  `0001_rls.sql:34` is not in play and only the trigger can raise it. It runs in CI on
  every push and PR. The true, narrower claim is *"nothing automated verifies it on the
  **production** database."*
- **C6.** The daily-cron prerequisite is **withdrawn**. DDL in Postgres is
  transactional, so a purge written as one `BEGIN; DROP TRIGGER; DELETE; CREATE
  TRIGGER; verify; COMMIT;` cannot leave the trigger off — the hazard was self-inflicted
  by the proposed procedure. An existence check is also weaker than a bites test, and
  the only host for a daily one is the unmonitored `backup` cron.

Worth noticing **where** this error sat: inside the section written to correct three
other errors, in a file whose own lesson is *"a plausible consequence reasoned out
rather than verified."* A universal negative — "nothing automated has ever" — is the
shape most worth distrusting, and this one was written while checking someone else's
work.

**Spec §8's three open owner decisions were answered 2026-08-18**: the per-copy backup
sentence, a 7-day operator promise plus a `takedown_request` intake row (with Q5's
"owner is the backstop" withdrawn as unbuilt), and a bounded `verification_method`
enum replacing `identity_note`. See §8's answer table. Implementation runs in three
branches; the plan covers the first.
