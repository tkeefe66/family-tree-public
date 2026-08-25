# Held decisions

**Created:** 2026-08-14. Two things are built up to the point where the next move
is a decision, not more code. Both were deliberately stopped rather than guessed.

Neither is urgent. Both get more expensive to decide later than to decide now,
for different reasons: one because the test surface grows, the other because a
second member makes it live.

---

## 1. Membership enforcement — worth 706 test call sites?

**Status:** designed, not built. §4 of
`docs/superpowers/specs/2026-08-14-multi-tree-small-version-design.md`.

**What it is.** `withTenant` (`src/lib/db/tenant.ts`) sets `app.tenant_id` from
whatever its caller passes, and the RLS policy is `tenant_id =
current_setting('app.tenant_id')` with no membership predicate — so whoever sets
the GUC picks the tenant. The proposal replaces the bare `set_config` with a SQL
function that takes a *reason* and verifies it: a membership row for this user and
tenant, or an unconsumed invite, and refuses otherwise.

**Why it stopped being urgent.** Decision 0 shipped on 2026-08-14
(`soleMembership`, commit `1543780`). That closed the path this was guarding —
an account silently routed into whichever tree it joined first. With the tenant no
longer attacker-influenced in this version, §4 moved from *essential* to
*defence-in-depth*.

**What it costs.** 17 `withTenant` call sites in `src/` and `scripts/`, and **706
in `tests/`**. The test number is the decision: keeping a `(tenantId, fn)` overload
"for tests" would ship the documented bypass inside the module implementing the
control, so the honest options are a codemod or an explicit
`withTenantUnchecked(tenantId, fn, reason)` on an exact-equality allowlist.

**What it is NOT.** Not "the database refuses." `app.tenant_id` is a placeholder
GUC and therefore `USERSET`, so `app_rw` can bypass any function with
`SET LOCAL app.tenant_id = '…'` — demonstrated, along with three failed
mitigations. `app_rw` also holds write access to `membership` (required by
`invites.ts`), so it could mint its own row and pass the check legitimately. It is
a **chokepoint plus a greppable rule**, and weaker than the two precedents usually
cited for it (`membership_linked_person_unique`, the `family_union` CHECK), which
are constraints the app role cannot drop. Any future write-up that upgrades this
claim is wrong.

**Decide when:** before a third tree exists, or before anyone holds two
memberships. Until then the failure it prevents cannot occur.

---

## 2. Undo's role boundary — DECIDED 2026-08-18: curator-only

**Decided by the owner, 2026-08-18. Undo is administration, not editing.**
`_undoRevision` now refuses any caller whose `ctx.role` is not `CURATOR`, as its
first statement — before the revision read and long before any write. Pinned by
`tests/undo-role-gate.test.ts`, which also asserts a curator still succeeds (so
a blanket `throw` cannot satisfy it) and that the record is untouched when a
member is refused (so an implementation that undid first and threw afterwards
would fail).

**Why this side of the fork.** The section below laid out the two readings and
noted the answer was not obvious. What settled it was that Task 10 had already
shipped `MEMBERSHIP_ROLE_BLURB`, telling every reader of `/members` that a
Curator can "undo changes" — so the app was making a promise the code did not
keep. Gating the action is the smallest change that makes the shipped copy true.
The competing reading (relax the page instead) would have required rewording
copy that shipped the day before and widening the tree-wide audit log to every
member, which per D11 contains a departed member's name the app cannot delete.
That is a privacy decision, and it should not ride along inside a permissions
fix.

**What it costs, stated plainly.** D8 stands: a member still cannot undo their
own mistake, and that compounds with the "Widowed" option that writes a death
event for a third party. The third option nobody had costed — a member may undo
only revisions where `changed_by` is themselves — properly closes D8 and remains
the right answer if D8 ever bites. It needs per-row filtering on the Activity
page and a copy change, so it was deliberately not done under time pressure.

**Urgency, for the record.** This section said "decide before a second member
accepts an invite. Today there is one member, so both readings behave
identically." That was already false when written: two MEMBER accounts joined
production on 2026-08-17. See the 2026-08-18 correction in
`docs/DEFERRALS-single-user.md`.

**The section below is kept, not deleted**, against this file's own closing
instruction — because the reasoning it records is what a future revisit of D8
needs, and deleting it would leave only the verdict. It is history now, not an
open question.

---

### (historical) The fork as it stood before the decision

**Status:** unchanged in code. `docs/DEFERRALS-single-user.md` row D2.

**The facts.** `undoRevisionAction` has no role check (`grep ctx.role
src/lib/actions/undo.ts` → nothing), and `submitUndo`
(`src/app/(authed)/_components/undo-actions.ts`) is an independently reachable
`'use server'` export. `/app/activity` is curator-gated and its own comment says
*"a link is not a permission"*. `person/[id]/details/page.tsx` hands a member a
live `revisionId` through the removal banner.

**Why this is not simply "add a gate".** On 2026-08-14 the owner resolved D1 as
*open editing stands — members may do anything in the tree; the defect is that the
rule is unstated*. Under that answer, undo being reachable by a member is not a
privilege escalation. It is **consistent**, and the curator-only *page* is the
thing out of step. Fixing it that way would also close D8, where a member cannot
currently undo their own mistake.

**So the fork is:**

| | Consequence |
|---|---|
| **Undo is a member capability** | Relax the Activity page gate. Closes D8. Consistent with D1. A member can undo anyone's change, including a curator's |
| **Undo is a curator capability** | Gate the POST. D8 stands as a known limitation. Contradicts D1 unless "read the whole audit log and revert it" is argued to be administration rather than editing |

The distinction that would settle it: is undo *editing* (members do that) or
*administration* (curators do that)? Reverting your own last change reads as
editing; reverting someone else's from a tree-wide log reads as administration.
A third option nobody has costed is allowing a member to undo only revisions
where `changed_by` is themselves.

**Decide when:** before a second member accepts an invite. Today there is one
member, so both readings behave identically.

---

## How this file should end

Not by being edited into agreement with whatever gets built. When either is
decided, record the decision and the date, move the work into a spec or a commit,
and delete the section — a held decision that has been made is not a held
decision, and this file is only useful while it is short.
