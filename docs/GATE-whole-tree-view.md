# Whole-tree view — gate

What was and was not verified on the `whole-tree-view` branch.

Design: `docs/superpowers/specs/2026-08-11-whole-tree-view-design.md`
Plan: `docs/superpowers/plans/2026-08-11-whole-tree-view.md`

---

## Automated

- `npx tsc --noEmit` — clean.
- `npm run lint` — clean apart from one pre-existing warning (`tenant` unused in
  `tests/rls-isolation.test.ts`), untouched by this branch.
- `npm test` — 662 passing, 66 files.
- `npm run build` — succeeds; `/tree` appears as a route.

New coverage:

| File | What it pins |
|---|---|
| `tests/tree-generations.test.ts` (13) | Layering: chains, siblings, longest-path-wins, a couple always level, the uncle-and-niece case, unrelated families, a person with no relationships, cycle tolerance, determinism — and that `componentOf` means **family**, not couple. |
| `tests/whole-tree-layout.test.ts` (11) | Every person placed once, generations as rows, no overlaps, aunts/uncles/cousins present and level with their kin, disconnected families apart, vertical drops, determinism, origin normalised. |
| `tests/family-graph.test.ts` (7) | Everyone returned including the unconnected; empty unions dropped; every referenced id resolves; status carried. |
| `tests/tree-band-labels.test.ts` (5) | Viewer-relative generation labels in both directions, and the fallback when the viewer is not linked to the tree. |
| `tests/whole-tree-scale.test.ts` (5) | Cost at 100 / 500 / 1000, a 2-second budget, and no overlap at 500. |

## The focus page did not change

The refactor moved `TreeChart` and rewired it to take a finished layout. That is
the app's most-used screen, and a green unit suite does not prove a rendered
page is unchanged — so `scripts/qa-viewport.js` was run against it afterwards:

**17/17 passing**, identical to before the refactor. 390px framing, the 18px
type floor, tap-versus-drag under real touch, rendering with JavaScript off, and
the whole accessibility structure.

## Whole tree, in a browser

Against the dev tree (29 people, 6 generations), 6/6:

- 29 cards and 57 connectors in one chart.
- 6 generation rows — the focused view can only ever show 4.
- Patrick (generation 0) and Mia (generation 5) on one surface, which no
  amount of panning the focused view could achieve.
- Generation headings read "Your parents' generation", "3 generations below
  you" — verified with a linked viewer, and the plain "Generation N" fallback
  verified without one.
- Clicking a person still opens their focused page.

## Scale — measured

`tests/whole-tree-scale.test.ts`, synthetic branching family, three children per
couple, one cousin marriage so the graph is a DAG.

| People | Layout | Chart size | Fit scale at 1280px | Name height at fit |
|---:|---:|---|---:|---:|
| 101 | 1.0 ms | 10,320 × 888 | 0.124 | 2.2 px |
| 501 | 1.6 ms | 50,320 × 1,288 | 0.025 | 0.5 px |
| 1001 | 3.1 ms | 100,320 × 1,288 | 0.013 | 0.2 px |

**Fast enough: not the constraint.** 3.1 ms for a thousand people, and growth is
close to linear. A budget test fails at 2 s, so a change making this quadratic
breaks the build rather than merely feeling slow.

**Readable: the real ceiling, and it arrives far earlier.** A generational chart
is inherently wide and flat — roughly 100 units per person across, against a
height that stops growing once the generations run out. Two thresholds:

- **~7 people** — past this the fitted view is already below 1:1, so names
  render smaller than the app's 18px floor. In practice the fitted view is an
  overview from almost the first day, and reading means zooming in. That is the
  intended behaviour, not a defect.
- **~250 people** — past this the chart cannot fit even at the whole-tree floor
  of 0.05, so the fitted view stops showing everything and centres on the viewer
  instead. This is where "see my whole family at once" stops being literally
  true.

The second number is the one that matters for the next piece of work.

## NOT verified

- **DOM cost at scale.** Every card is a real `<a>` and every connector an SVG
  `<line>`, so a thousand people is roughly 1,000 cards and 3,000 lines in the
  document. Layout is 3 ms; *rendering* that was never measured, and it is the
  cost that would actually be felt. It needs a thousand people in a database
  and a real browser.
- **390px with a large tree.** The focused chart is covered at 390px; the whole
  tree at that width was not, at any size.
- **Touch, screen reader, JavaScript off — on `/tree` specifically.** The
  components are shared with the focused view, which is verified for all three,
  but `/tree` itself has only been driven with a mouse.
- **A tree with a genuine cycle.** Handled by construction and unit-tested, never
  seen in a real database, because every write path prevents it.

## Known and accepted

- **An uncle married to his niece is drawn level with her**, pulling her up out
  of her sibling row. Unavoidable with one row per generation; a chart cannot
  draw a couple both level and at different depths. Unit-tested so it stays a
  known compromise rather than a surprise.
- **The fitted view is a shape, not names.** See above. Zooming in is the
  reading mechanism.
- **Disconnected people are drawn as single-card islands.** Deliberate — a view
  claiming to show everyone must not hide the people you have not linked yet —
  but on a large tree they add width.
- **Crossings are not routed around.** Same as the focused view: the graph is a
  DAG, and a crossing line *is* the cousin marriage.
- **Sibling order is stable but arbitrary**, inherited from the child-link
  ordering. Birth order needs each child's BIRTH event, which the child-link
  loader does not read.

## Deliberately deferred

Person search and viewport virtualization, sequenced behind these numbers rather
than guessed at. The ~250-person readability ceiling is the trigger for both:
search because panning to find someone stops working around there, and
virtualization because that is also roughly where DOM cost becomes worth
measuring.

## Deployed

Merged and deployed as `e3d6570` on 2026-08-11. The interaction layer added
afterwards — click-to-select and the action panel — is recorded separately in
`GATE-tree-interaction.md`.
