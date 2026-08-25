# Graduated edit scope — PARKED 2026-08-13

> **Scope note, 2026-08-13.** The *scope ladder* is parked. The last section,
> "disjointed trees", is **not** — it was resolved the same day and shipped, and
> is rewritten below to record what happened rather than what was proposed.

Brainstormed to a near-complete design, then parked by the repo owner in favour
of "members can do anything in the tree". Nothing was built. This records the
decisions and — more usefully — the two findings that outlived the feature, so
neither has to be rediscovered.

## Why it came up

QA of the contacts feature: the Contacts tab shows an **Edit** control on one
person and not another, with nothing explaining why. `mayWriteContactsOn` grants
curators write on anyone and members write only on their own linked person. The
absence is silent — no copy, no disabled state.

The proposal was to replace that binary with a ladder set at invite time.

## The finding that matters most

**There is no person-edit permission check in this codebase at all.**

`ctx.role` appears **zero times** in `src/lib/actions/person.ts` and
`src/lib/actions/family.ts` — verified 2026-08-13. Any MEMBER can rewrite names,
dates and marital status, soft-delete any person, create unions and attach
children. Contacts are the *only* person-adjacent surface with a write rule.

Already recorded as `docs/DEFERRALS-single-user.md` D1. ⚠ **Corrected 2026-08-13:**
this paragraph said `members/page.tsx` "tells users" that *"Curators administer
the tree; a member reads it."* It does not — that is a **source comment** at
`members/page.tsx:31`, above `const isCurator`, and it is rendered nowhere. The
page shows the raw enum (`{m.role}`, `:51`). So the gap is not a broken promise
to users; it is that the app never states what a role permits, and the true
answer today is "a MEMBER may do everything except manage members and open
Activity".

Consequences for anyone picking this up:

- A scope ladder would be the **first** such check, not a refinement of one. The
  bulk of the work is gating ~6 internals in `person.ts` and ~10 in `family.ts`,
  and that work is identical whatever scope mechanism is chosen.
- Backfilling existing members to a restrictive scope is a **restriction** of
  what they can do today, not a preservation of it. An early draft of this
  design claimed the opposite; it was wrong.
- Production currently holds exactly **one** membership, a CURATOR. So the
  backfill value is presently irrelevant, and the decision that actually matters
  is the default on new invites.

## The second finding: setting scope on an invite escalates privilege

`invite.role` already exists and `acceptInvite` writes it into `membership`, so
"set it at invite time" extends a mechanism rather than building one.

But `DEFERRALS-single-user.md` D14 records that **any member may invite**, with
no per-tenant cap. Put scope on the invite and any member can hand out any
scope, including full-tree edit. Whatever ships must constrain the granted scope
to the granter's own, or move invite creation behind a role check first.

## Decisions reached, if this is picked up again

| | |
|---|---|
| Two axes, not one | `role` (`MEMBER`/`CURATOR`) keeps administration; a separate `edit_scope` governs editing people. A full-edit member who cannot manage members or read `CURATORS` contacts is a capability that does not exist today. |
| Rungs | `SELF` → `DIRECT` → `EXTENDED` → `ALL` |
| Distance | **Shared-union steps.** Level 1 = anyone attached to a union you are attached to, which is exactly spouse, parents, siblings and children — siblings fall out free, with no relation names enumerated. Level 2 = the same step again: grandparents, grandchildren, aunts/uncles, nieces/nephews, in-laws, step-relations. |
| Creation | Curator-only. Scope governs edits to people who already exist, so it never self-expands. This reversed an earlier answer in the same conversation; the later one stands. |
| UI naming | Show rungs as "Just themselves" / "Their close family" / "Their extended family" / "Anyone in the tree", not enum names. |

## Mechanism: resolve lazily, keep the predicates pure

Three approaches were compared. **A, amended:** resolve the scope set at the
call site that needs it — never in `runInTenant`, which has 39 call sites, most
of which never ask. Two pieces: `resolveEditScope(tx, viewer)` running one CTE,
and a pure `mayEditPerson(personId, scopeSet)`.

Purity is the property being protected. Every permission rule here today is a
pure synchronous function taking no database, which is why
`tests/contact-visibility.test.ts` can assert a TypeScript predicate and its SQL
twin agree row for row. A naive distance rule makes every predicate `async` and
database-bound and loses that.

Four things established while comparing:

- **`ALL` must short-circuit before the query.** A literal id set means every
  person in the tenant. The type wants to be a sum —
  `{kind:'all'} | {kind:'set', ids}` — designed in, not discovered.
- **The set can go stale inside a request.** Person edits take
  `lockTenantGraph` (`person.ts:383`); a set resolved before the lock reads a
  pre-lock READ COMMITTED snapshot. The write path must re-resolve after
  acquiring it. `tenant.ts:16-30` documents this class of bug for the cycle
  guard.
- **RLS forces the CTE inside the tenant transaction** —
  `set_config('app.tenant_id', …, true)` is transaction-local.
- **Fan-out is not a concern.** No page carries per-person edit affordances: the
  tree pages offer navigation and "add relative" only, and the details page
  renders `InfoPanel`'s edit forms *unconditionally* — it takes no `canWrite`,
  only `ContactsPanel` does. Max cardinality is one person per request.

Rejected, with reasons worth keeping:

- **Query-per-check.** Not for fan-out, which does not exist, but because it
  scatters 16+ `await` checks with no single place stating the rule.
- **Materialised scope table.** A new correctness surface, with invalidation on
  every union and child-link change, for a rule with no users and no measured
  cost. Largest local tenant is 38 people.
- **Inline CTE filter, mirroring `listForPerson`.** Does not transfer.
  `listForPerson` filters rows by a column already on the row; scope is a
  property of position in the graph, and the call sites are single-row UPDATEs.
  `UPDATE … WHERE id IN (CTE)` turns a denial into "0 rows affected",
  indistinguishable from not-found — destroying the distinction
  `ContactAccessDenied` exists to preserve.

**`traversal.ts` cannot be reused.** `ancestorsOf`/`descendantsOf` walk strictly
vertically and never reach spouses or siblings at any depth. Shared-union
distance is an *undirected* step over a union's partners and children. Copy
`graph-guard.ts`'s parameterised step-join instead — its discipline (fail
closed, path-array guard, soft-deleted people included) is what a permission
rule wants, unlike `traversal.ts`'s display-oriented depth cap and soft-delete
filter. DIRECT = 1 step, EXTENDED = 2, so no depth cap is needed. ~40 lines.

## Disjointed trees — RESOLVED 2026-08-13, option 1 chosen and shipped

⚠ **This section previously read "Left live, not parked" and stated "There is no
rule requiring a new person to connect to anyone, and that is deliberate", with
"Ban it" listed as unchosen option 1. That was overtaken within hours by two
commits on this same branch and is corrected here rather than deleted, because
the reasoning against the ban is still the reasoning a reader needs to
understand the shape of what shipped.**

The owner chose option 1. It is in the code:

- **`97bfc51` — "a new person must connect to the tree."** The guard is
  `_createPersonStandalone` (`src/lib/actions/person.ts:197-205`): it calls
  `personRepo.hasAnyLive(tx)` and throws `CONNECT_TO_TREE_MESSAGE` (`:191-195`)
  before any write.
- **`c858d84` — "refuse a disconnected person at page load, not at submit."**
  `/person/new` now decides what to render before anything is typed, via the
  pure `newPersonGate` in `src/app/(authed)/person/new/gate.ts`, which the page
  feeds the same `hasAnyLive` answer.

Four properties of the shipped rule that a reader will otherwise get wrong:

1. **The guard sits on standalone creation only**, not on `_createPerson`.
   `resolvePerson` in `actions/family.ts` calls `_createPerson` for every
   add-parent / add-spouse / add-child / add-sibling flow, creating the person
   and attaching them in one transaction. A guard inside `_createPerson` would
   refuse all of those the moment a tree stopped being empty — i.e. immediately.
   `tests/actions-person.test.ts` drives `_createPerson` directly in a populated
   tenant and fails if the guard is ever moved there.
2. **An empty tenant may still create its first person.** There is nothing to
   attach a first person to, and tenants come only from seed. The rule is stated
   in terms of the tree's contents (`hasAnyLive`, a `limit(1)` existence check),
   not on how the tenant was made, so a tree whose people were all removed can
   start again.
3. **The refusal happens at page load**, and the page and the action share one
   string — `gate.ts` imports `CONNECT_TO_TREE_MESSAGE` from the action rather
   than restating it, and `tests/new-person-gate.test.ts` asserts they are equal.
   The page check is UX; the action-layer guard is still the boundary and still
   refuses a direct POST.
4. **Pre-existing disconnected people were not touched by the rule.** It gates
   creation only; nothing sweeps or flags what already exists. Per the owner,
   the six disconnected people in the **dev** database were soft-deleted by hand
   on 2026-08-13 — *reported, not verifiable from this repo: no script and no
   `docs/OPS-*.md` entry records it, unlike the production reset of 2026-08-11.*
   Nothing in the app surfaces disconnected people either way, so a tree that
   holds some gives no sign of it.

**What the ban cost, as predicted here and still true.** You cannot record a
relative before you know how they attach — the objection that made this option 1
rather than the obvious answer. `CONNECT_TO_TREE_MESSAGE` is deliberately not
permission-shaped and names the flow that works, which softens the dead end but
does not remove it.

**The tests this section warned would break did not.** `tests/tree-generations.test.ts`
("a person with no relationships"), `tests/whole-tree-layout.test.ts`
("disconnected families apart") and `tests/family-graph.test.ts` ("everyone
returned including the unconnected") all still pass — the first two are pure
domain functions over hand-built literals and touch no database at all, and the
third calls `personRepo.create` directly (`family-graph.test.ts:31`), below the
guarded action. So the **layout** still handles disconnected people correctly,
which matters: option 3's groundwork survives intact if the ban is ever
revisited.

The two options not chosen, kept for that revisit:

2. **Curator-only disconnection** — members must attach, curators need not. A
   member who genuinely does not know the link cannot record what they know.
3. **Keep it, make it visible** — creation stays open, but the app knows which
   people attach to nothing and says so: a count on the tree home, a filter, a
   marker on the person's page. Disconnection becomes a visible to-do rather
   than silent drift. Cheapest of the three: `family-graph` already
   distinguishes connected from unconnected in order to lay them out.
