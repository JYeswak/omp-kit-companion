# Review round 1 — Muse (visual design lead) + integrator's own measurement

Reviewer: `PlanReviewMuse`, model Muse Spark 1.3, fresh conversation, whole-plan read.
Round: 1. Recorded 2026-12-17. Plan revision under review: `plan(visuals): draft` (`1015e6a0a9`).

The reviewer was asked to judge whether the plan's structure can produce client-grade quality, not
compliance — and to give a diff-style revision for each objection.

## Verdict

> "The plan as written produces **compliance, not quality**. It will reliably produce 24 passing
> visuals that score green and look forgettable next to Jeffrey Emanuel's sites. The machinery
> (extract → spec → build → check → score → review) is sound; the shape target (≥24 over ≥5
> classes), the one-size a11y rule, the thin motion contract, the missing fallback, and the
> near-absent voice spec are what will keep it mediocre."

## Material objections

**M1 — the count target is the enemy of the density the references win on.** (severity: blocking)
The plan's own §3.1 shows that quality on the reference set is *one or two dense, labelled,
load-bearing objects per page* plus a uniform supporting cast. A gate demanding ≥24 items before
"done" pays for thinness: 24 items each just complete enough to pass `validate.mjs`. It also
contradicts the plan's own vanity-metric ban two paragraphs later ("catalog size as a success
proxy"). Revised to a tiered catalogue with per-tier density floors.

**M2 — the score axes cannot see composition.** (severity: blocking)
Rest state, data contract, a11y, motion, bytes, caption, coverage are all *floors*. None sees label
density, primitive count, text-as-live-text, hero dominance, or rhythm. A page can score ≥1.0 on
every axis with eight identical thin instruments and no hero. Revised: score gains composition
axes measured from the per-visual record, and the count axis becomes a band around the measured
reference median, not a floor.

**M3 — two refusals jointly force filler.** (severity: major)
NP-8 refuses the same data drawn twice; R22 refuses a section with no artifact. Together, every
section must carry a visual and no two visuals may show the same data — so a page invents visuals
for sections that deserve prose. The references do neither: classic-patents ships zero large
visuals above the fold. Revised: an explicit "no visual, with a reason" declaration is legal and
checked; filler is refused.

**M4 — the a11y axis is median-relative and the reference median is zero.** (severity: major)
Measured: reference `share_with_equivalent` median is **0.00** (0 of 8 pages put a table, details
or data link beside their visuals). A "≥ reference median" rule therefore passes with nothing.
Revised: accessibility axes are absolute floors, not comparisons; the median comparison applies
only to the axes where the reference set actually leads.

**M5 — the motion contract is compliance-shaped.** (severity: major)
"Respects reduced motion" says how motion must fail; it does not say what motion is for. Revised:
every item's motion contract must name the state change or question it reveals and its rest frame;
a loop with no consequence is refused (already NP-9, now enforced by the contract, not only the
checker).

**M6 — absent-visual fallback is unspecified**, which is where these systems break. Revised: each
archetype declares the visual classes it requires and the fallback it renders when an item is
absent at build time; the fallback is a built, checked artifact.

**M7 — caption and caveat voice is barely addressed.** Revised: caption contract states the
measured claim, the caveat's home, the length ceiling and the banned constructions (invented
analogy, unattributed comparison).

## Integrator's own measurement (not the reviewer's)

Per-visual extractor extended and run over eight reference homepages (1365×768, Playwright, every
svg/canvas/img/video/iframe ≥160×100 with an asserted element coverage):

| site | visuals | svg | canvas | img | median primitives | svg w/ labels | hidden from AT | with alt | with rest | with motion | with equivalent |
|---|---|---|---|---|---|---|---|---|---|---|---|
| asupersync | 7 | 7 | 0 | 0 | 5 | 3 | 1.00 | – | 1.00 | 0.00 | 0.00 |
| brennerbot | 0 | 0 | 0 | 0 | – | 0 | – | – | – | – | – |
| classic-patents | 0 | 0 | 0 | 0 | – | 0 | – | – | – | – | – |
| agent-flywheel | 0 | 0 | 0 | 0 | – | 0 | – | – | – | – | – |
| frankenchemistry | 6 | 2 | 4 | 0 | 10 | 0 | 0.17 | – | 0.33 | 1.00 | 0.00 |
| frankensqlite | 5 | 3 | 0 | 2 | 15 | 3 | 0.00 | 1.00 | 1.00 | 0.60 | 0.00 |
| frankentui | 16 | 2 | 0 | 13 | 16 | 0 | 0.06 | 1.00 | 1.00 | 0.75 | 0.00 |
| mcpagentmail | 24 | 21 | 2 | 1 | 47 | 17 | 0.29 | 1.00 | 0.92 | 0.54 | 0.25 |
| **median** | **5.5** | | | | **15** | | **0.167** | **1.00** | **1.00** | **0.60** | **0.00** |

Three findings the review did not have:

- **The median page has 5.5 large visuals, not 24.** Three of eight have none at all.
- **No reference page puts an accessible equivalent beside its visuals** (median 0.00; only
  mcpagentmail reaches 0.25). Our a11y floor must therefore be absolute, and our advantage over
  the reference set is real rather than assumed.
- **Density lives in one object**: the frankensqlite hero is 1134×822 with 126 primitives and 40
  live text labels; mcpagentmail's is 1232×575 with 24. A page is carried by its largest object,
  which is why hero dominance is a scored axis.

## What the integrator accepted, and what it rejected

- Accepted: M1 (tiered catalogue with density floors), M2 (composition axes + count band),
  M3 (legal absent-visual declaration), M4 (absolute a11y floors), M5 (motion contract names the
  consequence), M6 (archetype fallback), M7 (caption contract).
- Rejected: nothing in this round. The reviewer's proposed 10–12 item catalogue is adopted with
  one change: the plan keeps the existing 8 instruments *supported* (they are shipped contracts)
  while the catalogue advertises the tiered set, so retiring an instrument is a separate, later
  decision rather than a silent deletion.

## Marginal value of another pass

Every objection was material and all seven were integrated. Another pass is justified only if a
reviewer can name an axis that is still unmeasured, or a refusal that can be satisfied without the
outcome. That is what round 2 tests.