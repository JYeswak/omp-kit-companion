# Round-5 design review — `PLAN_VISUALS.md` (rev 4)

Read: §1, §3.1a, §5 (both levels), §6.1, §7, plus `review_round_4_muse.md` (verdict: CONVERGED + one sentence) and `review_round_4_deepseek.md` (verdict: round 5 needed, 7 objections). Rev 4 closes most of the DeepSeek list — but not all of it, and the numbers added to close it introduce new over-precision. This review replays each remaining item against the actual rev-4 text.

## Material objections

**1. Major — R37 and R40 are still not evaluable from the specified fields. (DeepSeek #7, still open in rev 4)**

- NP-6 (§6, line 157) refuses when "`max/min < 2` or the spread is inside the declared noise band unless the encoding is declared `ratio|delta|log`" — but no `encoding` or `noise_band` field exists in any §6.1 data schema or in the step-4 item contract (line 248: `{id, version, class, tier, role, data schema, rest state, motion…, a11y…, caption…, what_it_shows, refusals, planted negative, density floor…, min size, js_budget_bytes…}`). There is no declarer: NP-6 names none, and `validate.mjs` "refuses an incomplete item," so a builder who invents the field risks failing validation. A chart builder cannot implement R37 without reopening plan space — the exact failure round 2 objected to.
- R40's count formula is stated only for `diagram_set` (§6.1: "nodes + edges"). `live_canvas_exhibit` ("ordered list of states with the values each shows"), `plate` ("list of labels and callout meanings"), `image_card` ("alt text mandatory + caption"), and the re-admitted v1 instruments have no count rule, yet §5(e) (line 112) enforces R40 uniformly by "row/point/state count."
- **Drop-in:** append to the step-4 contract after `what_it_shows`: "`encoding: linear|ratio|delta|log` and `noise_band: {min, max}` on every chart-class item (declarer: the item, not content; defaults `encoding: linear`, `noise_band` unset = R37 applies on `max/min` only)"; and add one R40 count row to §6.1: "`live_canvas_exhibit` = frames, `diagram_set` = nodes + edges, `plate` = labels + callouts, `image_card` = alt + caption present, instruments = v1 row/point counts."

**2. Minor (spec bug, one-token fix) — the section-visual refusal still has two code numbers. (DeepSeek #3, still open in rev 4)**

- §5(g) (line 112) emits `R35_SECTION_VISUAL_UNDECLARED`; NP-13 (§6, line 164) emits `R47_SECTION_VISUAL_UNDECLARED` for the same condition, while R35 already names `R35_RAW_MARKUP_IN_CONTENT` (§5(d), NP-2). A builder implementing §5 and a selftest asserting NP-13 cannot agree on the code.
- **Drop-in:** in §5(g), replace `` `R35_SECTION_VISUAL_UNDECLARED` `` with `` `R47_SECTION_VISUAL_UNDECLARED` ``. R35 stays reserved for raw markup.

**3. Minor (process inconsistency) — `visual verify` and `selftest --item` are shipped twice, once before the gates they verify exist. (DeepSeek #4, half-open in rev 4)**

- Step 4 (line 248) ships "`site visual add/show/update/deprecate/retire/verify/render`, `site spec show/validate`, `site selftest --item`"; step 5 (line 249) ships "**Then** … `site visual verify` and `site selftest --item` — they verify codes that do not exist until this step." Both verbs appear in both steps, and step 4's copy still predates the R34–R47 gates.
- **Drop-in:** in step 4, end the ship list at "`site spec show/validate`" (delete "`site selftest --item`" and change "`…/retire/verify/render`" to "`…/retire/render`"); step 5 remains the sole owner of `visual verify` + `selftest --item`.

**4. Minor (over-specified content rule) — the caption contract leaks measurement scaffolding into shipped prose. (§7)**

- "The comparison names a registered reference extract id" forces every shipped caption on every content page to cite a measurement artifact — extract ids belong in score rows and review receipts, not in reader-facing captions. Separately, "carries slot (4) verbatim" turns the 50-word note into a string-equality gate on prose: it enforces duplication, not comprehension.
- **Drop-in:** replace with "the comparison names its comparator (a registered reference extract id where the comparison is against the reference set; otherwise the named source)… the note addresses slot (4) in its own words." Byte-checks stay on lengths and the token list; fidelity stays with the non-author cue.

**5. Minor (unmeasured precision) — `js_budget_bytes` ceilings have no measured basis. (§5 tier table)**

- `hero_flow ≤ 65536`, `figure_flow ≤ 32768` are exact powers of two, but §3 measures no JS bytes anywhere — these numbers close DeepSeek #1 syntactically (every tier now carries a number) without the measurement the rest of the plan demands of every threshold. A fabricated-precise ceiling invites gaming (split the bundle) and false confidence alike.
- **Drop-in:** keep the numbers but label them: "`js_budget_bytes ≤ 65536 / ≤ 32768` (**provisional** — no JS-byte baseline in §3; step 6 re-baselines from built items and step 8 publishes the measured distribution)." Same treatment the plan already gives the 500 KB ceiling in §9.

## Where the sentence goes and how it is enforced

**Placement: §7, caption-and-caveat contract — not §1.** §1 states what the library *is* (versioned items, contracts, refusals); it has no enforcement hook, so any sentence added there stays commentary. §7 already owns caption authoring *and* the plan's one precedent for human-judgment enforcement (the superlative rule: checker enforces the token list, "the non-author review cue confirms the number earns the adjective"). The reader-grasp sentence is the same kind of rule — uncheckable by bytes, checkable by a non-author — so it belongs beside that precedent, enforced through the existing receipt `cues` field (NP-12).

**Exact line it follows** (end of the §7 caption paragraph):

> Banned constructions remain the invented analogy and the unattributed comparison.

**Insertion text** (new paragraph immediately after that line):

> Readability rule: the reader should be able to grasp each section's point from its heading, its visual's labels, and its caption alone — body prose is the backup, not the carrier. Grasp is judged by a non-author, never by the checker: `site review record` ships a `triad` cue, and a `pass` verdict requires the receipt's `cues` to confirm the heading/labels/caption triad carries the section's point without the body. A caption that merely restates adjacent body prose fails the cue (rework, not a refusal code) — and no item clears it by adding primitives, words, or ink.

The trailing clause is load-bearing: without it, the sentence becomes a sixth checker-shaped pressure (pad the caption until it "carries the point"). As written it is enforced once, by the party the plan already trusts with unmeasurable judgments.

## Round-4 clauses that are now checker-shaped or over-specified

Round 4 answered DeepSeek's "no numbers" blocker honestly in most places (hero_dominance 0.367 with five cited extracts, density floors tied to the frankensqlite object, 500 KB ceiling justified in §9) — but three additions are precision without measurement:

1. **`js_budget_bytes` 65536/32768** (objection 5 above) — powers of two with no §3 baseline. Over-specified; needs the provisional label, not a debate.
2. **Caption extract-id + verbatim-note rules** (objection 4 above) — new in round 4 alongside the four-slot contract. Round-4 Muse's own risk #2 already warned the caption form "optimizes the writer for slot presence… rather than for the one sentence the reader actually needs"; the verbatim-carry requirement doubles down on it.
3. **`focal_density` as a median-comparable axis** (§5 score table, line 122: reference "**15 primitives**; 4 labels for text-bearing diagrams"). The references declare no focal visual, so this "reference value" is the diagram floor copied across, not a median of anything — a floor wearing a median's clothes, on a page the author also chooses the focal object for. Least-fix: relabel it a contract floor (family: floors, like motion/R38), not a composition axis; the composition story is already carried by `hero_dominance` + `diagram_primitive_density`. Related residual pressure (not an objection): `hero_dominance ≥ 0.367` as a cohort-median gate still rewards concentrating ink in one box — asupersync at 0.143 is reference-parity and would fail it solo — but Level 2 gates the cohort median, so uniform pages survive; disclosed, watch in the cohort, do not redesign now.

## Verdict: round 6 needed — narrow fix pass, no redesign

Five objections, zero of them architectural: two one-token renames (R47, step-4 ship list), one schema fragment (`encoding`/`noise_band` + R40 counts), and two scope labels (provisional JS budgets, extract-id/verbatim caption rules). The end state round-4 Muse describes is real — absolute a11y floors, decorative/informative roles, rest-state equality, count band, identity-bound receipts — and the sentence above slots into §7 without disturbing it. **Round 6 should verify the five drop-ins against the exact lines cited and then close; no new design questions are open.**
