# Connected tree view — gate

What was and was not verified on the `connected-tree-view` branch.

Design: `docs/superpowers/specs/2026-08-11-connected-tree-view-design.md`
Plan: `docs/superpowers/plans/2026-08-11-connected-tree-view.md`

---

## Automated

All green as of the branch tip.

- `npx tsc --noEmit` — clean.
- `npm run lint` — clean apart from one pre-existing warning (`tenant` unused
  in `tests/rls-isolation.test.ts`), untouched by this branch.
- `npm test` — 609 passing, 61 files.
- `npm run build` — succeeds.

New coverage:

| File | What it pins |
|---|---|
| `tests/tree-layout.test.ts` (20) | Layout as a pure function: no card overlaps another, every stub lands on its sibling bar, every drop is vertical, one person is drawn once under a cousin marriage, bounds normalise to the origin, unresolvable ids are dropped rather than drawn as ghosts. |
| `tests/tree-view.test.ts` (4) | The seam. Query → layout on the real fixture, including the cousin marriage; no wire lands on a person the chart did not draw; Ellen's two unions read as different statuses; a person with no relatives lays out. |
| `tests/profile-queries.test.ts` (+9) | `TreeGraph` shape, per-union status, the empty-union filter and its scope, stable child ordering. |
| `tests/tree-layout.test.ts` (cont.) | `computeFrame`: fit-and-centre, whichever axis binds, never magnifying past 1:1, and the `MIN_SCALE` floor with its per-axis fallback. |
| `tests/marital-status.test.ts` (+5) | `deriveUnionStatus`, including divorce outranking death. |

## Manual, in a browser

Run against `npm run dev` on the Sullivan fixture at 1464×812. **Six defects
were found and fixed this way; none were visible to the test suite.** They are
listed in the `fix:` commit on this branch.

Verified after the fixes:

- Connectors reach card edges at every band; drops are vertical; sibling bars
  span their children.
- A current union draws as a double bar, an ended one dashed. Ancestor couples
  (both dead) draw solid, with "Widowed" in words.
- Ellen's two marriages are visibly different — `With Daniel Walsh / Widowed`
  against `With George Baker` — which is the complaint that started this work.
- Junction dots link through to `/union/{id}`.
- Clicking a person navigates and re-centres the chart on them.
- The chart opens framed on the whole family.
- Captions sit between the two partners rather than across their cards.

## Headless viewport, touch, no-JS and accessibility

`scripts/qa-viewport.js`, run against `npm run build && npm run start` on the
Sullivan fixture. **17/17 passing**, on both the dev server and the production
build. Reproduce with the invocation in that file's header; it needs
`puppeteer-core` installed outside this repo and adds no dependency to it.

It drives the installed Chrome at an exact 390×844 CSS-pixel viewport, which is
the point: Chrome will not size a real window that narrow, and page zoom skews
`innerWidth` away from CSS pixels, so the live-browser route never actually
tests the mobile layout.

| Area | Checked |
|---|---|
| 390px | The page does not scroll sideways; names and captions both measure 18px, the floor; the focus person is on screen; the framing never scales below `MIN_SCALE`. |
| Touch | Real `touchstart`/`touchmove` events, not synthesised clicks. A tap on a card navigates. A drag pans **and does not open the card**. A tap on a zoom control works. |
| No JavaScript | 9 cards and 18 connector lines render, and the viewport is a live `overflow: auto` scroll container. |
| Accessibility | The `<svg>` is `aria-hidden`; a band heading opens each generation; every card link has an accessible name; children carry a `Child of X and Y` sentence; **DOM order is reading order** — band by band, then left to right — asserted against measured card positions, not assumed. |

The touch pair is the one that matters most. `page.click` passes even when real
touch is broken, which is exactly how the `setPointerCapture` defect survived
the first QA round: a mouse click worked and nothing else was tried.

### Found and fixed by this round

- **The `MIN_SCALE` fallback was not a rare path — it is the phone path.** The
  gate previously recorded it as never executed. Ellen's tree cannot fit in
  390px without dropping below the readable floor, so every phone visit takes
  it. It is now covered by `computeFrame` tests directly.
- **The fallback centred the focus person on both axes**, leaving ~200px of
  empty paper above a chart whose height fit perfectly well. It now centres the
  chart on any axis it fits and the focus person only on the axis that
  overflows.
- **Three dead zoom buttons rendered with JavaScript off.** The chart is fully
  usable by scrolling without them; offering a control that cannot work is
  worse than offering none. They now render only after hydration.

## Still NOT verified

- **A real screen reader.** The accessibility tree, the DOM order, and every
  `aria-*` attribute are asserted mechanically, and Chrome's own accessibility
  snapshot is saved with each run — but no human has listened to it in VoiceOver
  or NVDA. Mechanical structure being right does not guarantee it *reads* well.
- **A real phone.** Chrome's touch emulation dispatches genuine touch events,
  which is what caught the tap-versus-drag question, but it is not a finger on
  glass: no pressure, no palm rejection, no momentum.
- **Pinch-to-zoom.** Two-pointer gestures are not exercised by the script. Drag,
  tap, and the zoom buttons are.

## Known and accepted

- **Three or more partners may cross.** Partners are laid to one side of the
  focus person, so a third partner's bar can cross an intervening card. Inside
  the spec's stated crossings allowance; no fixture reaches it.
- **A child shared by two unions is drawn once, under the second.** Francis
  Walsh is a child of both of Ellen's marriages (George adopted him). His card
  sits under the later union and the earlier union's sibling bar reaches
  sideways to him. Genealogically honest — it is a real shared child — but it
  reads as a jog rather than as a statement.
- **Sibling order is stable but arbitrary.** Ordered by `created_at, id`;
  because `now()` is transaction-scoped, a family written in one transaction
  falls back to uuid order. Birth order would be better and needs each child's
  BIRTH event, which the child-link loader does not read.
- **Ancestor `WIDOWED` means "partner A has died"**, not "the focus person's
  partner". `partnerIdOf` has no focus person to be relative to in an ancestor
  union. It only ever selects a line style there, and ancestor status is never
  rendered as words unless no wedding is recorded.
- **Adoption is unstyled.** `child_link.relationship_to_parent_a/b` is not
  drawn. A second dash vocabulary would collide with the ended-union dash.

## Deployed

Merged and deployed as `94f9056` on 2026-08-11, to
`https://family-tree.tomkeefe.ai`. Superseded in places by later work — see
`GATE-whole-tree-view.md` and `GATE-tree-interaction.md`.
