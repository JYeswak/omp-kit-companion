# Round-3 design review — PLAN_VISUALS.md (rev 2)

## Material objections that remain

### 1. Hero dominance ≥ 25 % as an absolute Level-2 gate will fail good pages and rewards inflation (Major)

**Line:** §5 Level 2, `hero_dominance` row — "largest visual ≥ 25 % of visual ink".

**Reason:** The plan's own reference set refutes this bar. asupersync ships seven uniform chapter diagrams (~279×154 each); its largest visual holds roughly 1/7 (~14 %) of visual ink. A page in that shape — or any gallery/ledger page built from the `gallery`/`ledger` archetypes, whose whole point is a uniform cast — fails the gate while being exactly reference-parity. Conversely the axis is gameable: "share of visual ink" is box area, not information. A thin hero wrapped in padding, a stretched viewBox, or a dozen decorative primitives inflates the numerator without adding a single label or idea, and every sub-check (rest state, density floor) still passes. The plan learned this lesson for counts (M2/M4: medians, bands, never floors) and then re-introduced the same sin for areas: an absolute floor on a composition property, duplicating the composition axis of the same name in §5 Level 1.

```diff
-| `hero_dominance` | largest visual ≥ 25 % of visual ink | quality lives in one dense object |
+| `hero_dominance` | composition axis only (page value vs reference median, no absolute floor); the page declares one focal visual and that visual clears the density floor (≥15 primitives, ≥4 live labels when it carries text) | quality lives in one dense object, measured by density, not box share |
```

If an absolute backstop is wanted at all, make it a band with a documented exception for uniform-cast pages (`gallery`, `ledger`, asupersync-shaped explanation pages), not a ≥ that a reference homepage itself would fail.

### 2. Byte weight is in two families at once — the plan contradicts itself (Major)

**Lines:** §5 Level 1 composition list ("byte weight") vs §9 ("No byte-weight comparison against the reference set … an absolute ceiling (≤ 500 KB …), not a median"); Level 2 `score_vs_reference` ("≥ 1.0 median on every composition axis").

**Reason:** If byte weight is a composition axis, Level 1/Level 2 demand beating the reference median on it — against Next.js framework bundles the plan itself says are meaningless to compare against (§9). If it is an absolute ceiling, it must not appear in the median-relative list. As written a verifier cannot tell which family governs, and `score_vs_reference ≥ 1.0 on every composition axis` either fails buildable pages or passes trivially depending on which paragraph the builder read. This is the exact M4 error (median comparison on the wrong axis) re-admitted one round later.

```diff
 -  - **composition (measured against the reference set's median):** hero dominance (largest visual's share of visual ink), diagram primitive density, live-label density, per-page visual count **band** 2–10 (references: 2), byte weight, motion-with-consequence.
+  - **composition (measured against the reference set's median):** hero dominance (largest visual's share of visual ink), diagram primitive density, live-label density, per-page visual count **band** 2–10 (reference median: 5.5), motion-with-consequence.
+- **weight (absolute ceiling, never median-relative):** page document plus inlined assets ≤ 500 KB uncompressed, measured locally and deterministically (reference transfer bytes are excluded: they bundle framework JS our single HTML does not carry — §9).
```

### 3. The caption contract is a ceiling with no floor — M7 was renamed, not landed (Major)

**Lines:** §7 "Caption and caveat contract" paragraph (30-word ceiling; three banned constructions; comparison-needs-extract).

**Reason:** Every clause is a refusal. Nothing tells the writer what a good caption *contains*, so this passes: "This chart shows data from the source, very impressive overall." (11 words, no analogy, no comparison, no superlative — green, and says nothing.) There is no required measured value with units, no source pointer, no one-sentence reading of the shape, no statement of what the visual does *not* show. Worse, the 30-word ceiling applies to the caption while the caveat may live in "its immediately-following note" — which has no ceiling at all, so fluff migrates one node down and the gate waves it through. And "superlative without a measurement" is not mechanically checkable without a closed token list; as written it is either dead code or an LLM-judgment call hiding inside `site check`.

```diff
 Caption and caveat contract (row 3 of the loop, `caption` field of every item): the caption states
 the measured claim and its source; the caveat lives in the caption or its immediately-following
 note, never in a tooltip; length ceiling 30 words; banned constructions are an invented analogy, an
 unattributed comparison, and a superlative without a measurement. `site check` refuses a caption
 over the ceiling or one naming a comparison with no reference extract.
+Every caption carries four slots: (1) the measured claim with value and units, (2) the source
+pointer, (3) one sentence saying what the shape shows (linked to the item's `what_it_shows`),
+(4) a caveat pointer — what the visual does not show. The immediately-following note, when used,
+has a 50-word ceiling and carries slot (4) verbatim. `site check` enforces: caption ≤ 30 words,
+note ≤ 50 words, comparison names a registered reference extract id, and superlatives match a
+closed token list in the spec (each hit needs a number in the same caption; the non-author review
+cue confirms the number earns the adjective).
```

### 4. §6.1 image-card class cannot ship, yet Level 1 requires two of it (Blocker)

**Lines:** §6.1 image-card row + "Until an in-toolchain attestation exists, the image-card class ships with **no admitted raster**" vs §5 tier table ("image card | 2 (`card_receipt`, `card_gallery`)").

**Reason:** The honesty of the attestation boundary is good — but its consequence is unplanned. With zero admitted rasters, `card_receipt` and `card_gallery` have no legal asset, `site visual verify` on either cannot pass, and Level 1 ("≥14 advertised items", "every one of the 8 archetypes writes a passing content.json", gallery archetype included) cannot close. A blocked class sitting on the critical path to acceptance is a hole, not a footnote. Either the attestation tool is step 0 work or the tier table stops counting the blocked class toward "done".

```diff
 -| evidence | image card | 2 (`card_receipt`, `card_gallery`) | raster allowed, text never baked into pixels (NP-1) |
+| evidence | image card | 2 (`card_receipt`, `card_gallery`) — **gated on step 0**: raster allowed, text never baked into pixels (NP-1); until the attestation tool (§6.1) exists these slots are placeholders and do not count toward Level-1 catalogue completeness |
+0. **Image-text attestation tool** — nominate the in-toolchain attestation (OCR/vision tool + version) that records `contains_text:false`, or formally defer the image-card class out of Level 1. Nothing else in Level 1 may depend on an admitted raster until this step closes.
```

### 5. §6.1 plate contract contradicts its own decorative rule and over-specifies taste (Major)

**Lines:** §6.1 plate row ("required caveat", "tokens-only colours", "no raster `<image>`") + boundary note ("A plate may be `aria-hidden` when it is decorative").

**Reason:** A decorative, `aria-hidden` plate that is refused unless it carries a caption, a caveat, and a label/callout a11y list is paying the full informative price for zero reader benefit — the equivalent and caption exist only to satisfy `validate.mjs`, never a human. That is checker-shaped specification: the artifact is shaped to pass, not to be excellent. Separately, "tokens-only colours" and "no raster" legislate taste and medium, not quality. A plate is "large labelled artwork"; whether its hillside is a token or a gradient, whether its texture is SVG or an admitted raster, is a designer decision the density floor (primitives, live labels) and the caption already govern. Nothing in the reference set justifies the ban — frankentui's only large artworks besides the hero *are* raster gallery cards.

```diff
-| `plate` | 1 labelled artwork plate | `{labels:[{id,text,x,y}], subject, callouts:[{ids,text}]}` | static inline SVG; tokens-only colours; no raster `<image>` | none, or one-time callout reveal | list of labels and callout meanings | required caveat | baked text in raster; overlapping labels; empty callouts |
+| `plate` | 1 labelled artwork plate | `{labels:[{id,text,x,y}], subject, callouts:[{ids,text}]}` | static artwork at full label density; raster only via an admitted image-card asset, never with baked text | none, or one-time callout reveal | informative plate: list of labels and callout meanings; decorative plate (`aria-hidden`): no equivalent and no caption required beyond the section's own | informative plate: required caveat | baked text in raster; overlapping labels; empty callouts on an informative plate |
```

### 6. diagram_set counts don't join up, and the density floor counts the wrong thing (Major)

**Lines:** §5 tier table ("diagram set | 4 (`arch_map`, `sequence_rail`, `state_ladder`, `contrast_pair`)") vs §6.1 ("1 section of linked diagrams"); §8 step 6 ("Diagrams must clear the density floor: an item under 15 primitives is refused as thin").

**Reason:** Is a diagram_set item one diagram (four items to build) or one section of linked diagrams (one item)? The tier table and the class contract disagree, so step 6 is unplannable as a bead: nobody knows whether "done" is one or four builds, and whether the 15-primitive floor applies per diagram or per section. And a raw primitive count is gameable — hatch fills, gridlines, and decorative ticks all increment it. The frankensqlite hero's 126 primitives matter because 40 of them are live text labels; the count never mattered alone.

```diff
-| `diagram_set` | 1 section of linked diagrams | `{kind, nodes:[{id,label,state}], edges:[{from,to,label}], flow:[ids]}` | deterministic static SVG layout (no force layout at build time) | opt-in edge reveal once; reduced motion shows all | nested list of nodes and labelled edges | required | unlabelled edge; empty nodes; a one-node diagram; under the 15-primitive density floor |
+| `diagram_set` | 4 items to start (`arch_map`, `sequence_rail`, `state_ladder`, `contrast_pair`), one idea per diagram | `{kind, nodes:[{id,label,state}], edges:[{from,to,label}], flow:[ids]}` | deterministic static SVG bytes (layout precomputed; method unspecified) | opt-in edge reveal once; reduced motion shows all | nested list of nodes and labelled edges | required | unlabelled edge; empty nodes; a one-node diagram; under the joint density floor (≥15 primitives **and** ≥4 live text labels when the diagram carries text — primitives alone do not pass) |
```

### 7. Prescribed implementations that should be observable behaviors (Minor, remove)

**Lines:** §6.1 `live_canvas_exhibit` motion cell ("rAF only while visible… pause on `visibilitychange`"), `diagram_set` rest cell ("no force layout at build time"), `live_canvas_exhibit` a11y-adjacent ("JS budget ≤ item ceiling" — no ceiling is defined anywhere in the plan).

**Reason:** Three instances of method-prescription. A diagram whose layout was force-simulated once, baked, and ships as deterministic bytes is indistinguishable from a hand-laid one and equally good — ban the nondeterminism (bytes must match across renders), not the tool. A canvas that never runs offscreen passes regardless of whether the mechanism is `visibilitychange`, IntersectionObserver, or disposal — tier-B should observe "no frame budget spent while hidden", not grep for an API name. And the JS budget ceiling is referenced but never given a number, owner, or measuring instrument: an unenforceable clause that will either block nothing or block arbitrarily.

```diff
-| static inline SVG final frame; `<canvas>` absent or hidden until motion opt-in | rAF only while visible and not reduced-motion; keyboard step/pause; pause on `visibilitychange`; JS budget ≤ item ceiling | ordered list of states with the values each shows, same data source as the canvas | required, states caveat / model limits | canvas replaces rest SVG; rAF ignores reduced motion; no keyboard path |
+| static inline SVG final frame; `<canvas>` absent or hidden until motion opt-in | no animation frames while offscreen, hidden tab, or reduced-motion (observed by tier-B, mechanism unspecified); keyboard step/pause path exists | ordered list of states with the values each shows, same data source as the canvas | required, states caveat / model limits | canvas replaces rest SVG; frames observed while hidden or under reduced motion; no keyboard path |
```

(Companion deletion: drop "JS budget ≤ item ceiling" everywhere unless a number, owner, and probe ship with it. Minor: §5's "(references: 2)" on the count band should read "(reference median: 5.5)" — fixed in the diff for objection 2.)

## Does the revised plan produce client-grade pages?

**Yes — with the seven fixes above, barely; no without them.** The round-1 revisions mostly landed as machinery, not переименовки: §3.1a's per-visual extraction is real measurement, the tier table carries genuine density floors (≥15 primitives, ≥4 live labels), NP-13/NP-14/NP-15 are enforceable gates (verified against the actual code paths — `render.mjs:149` raw-`svg` injection, `check.mjs:169` `data-instrument`-only walk, `render.mjs:241` blanket animation rule — all three cited bugs are real and the plan's R34–R43 answers each), and the NP-table rewrite plus §6.1 turn four class names into buildable contracts. M6 (fallback) half-landed — archetypes must declare fallbacks but no fallback artifact schema exists — and M7 (caption) landed as ceiling-only, which is why objections 3 stands. The remaining holes are all the same species: gates that measure the checkable proxy (box area, primitive count, caption length, token palette) instead of the quality property (focal density, labelled information, stated claim, designer judgment). Nothing here reopens plan space; each fix is a paragraph and a planted negative.

## Verdict: not converged

One more short pass is justified — not another architecture round, a tightening round: apply the seven diffs above (≈30 lines), add the step-0 attestation decision, and specify the fallback artifact schema M6 promised but never wrote. After that the plan is buildable, and the next reviewer should be refused unless they can do what this round did: cite a line, show the gaming move or the reference it fails, and write the replacement text.