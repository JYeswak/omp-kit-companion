# Material objections that remain

**1. Blocker — the frozen reference set contradicts the set every median and band is measured from.**
Lines 222 vs 50, 54–56, 129, 152, 239. §8 step 2 freezes the reference set as “homepages only, each with ≥1 content visual — … zero-visual pages are excluded”. The published table and every number derived from it include the three zero-visual pages: `PLAN_VISUALS.md:50` gives median 5.5 over eight pages, and `:54-56`, `:129`, `:152` justify the band with “three of eight carry none”. Excluding those pages leaves five pages (5, 6, 7, 16, 24) with median **7**, and excludes `classic-patents`, which `:151` cites as the evidence for NP-13. §9:239 still says “~8 homepages”. A builder cannot tell whether the pinned thresholds come from n=8 or n=5.

```diff
-2. ... run the pinned extractor on the frozen reference set (homepages only, each with ≥1 content visual — the spec-evolution-lab page and zero-visual pages are excluded and the exclusions documented); ...
+2. ... run the pinned extractor on the frozen reference set: the eight §3.1a homepages, including the three zero-visual pages (they set the lower end of the count band and are the evidence for NP-13); exclude only non-homepages such as the spec-evolution-lab page and document that exclusion; ...
```
and change `:239` “~8 homepages” to “the eight §3.1a homepages”. (If zero-visual pages are truly excluded, §3.1a:50–56, §5:114, §5:129, §5:152 and NP-14 must all be recomputed on the five-page median of 7.)

**2. Major — the count-band axis is not a median comparison, and its parenthetical contradicts the measured median.**
Lines 114–115, 50, 129. `:114` calls the list “measured against the reference set’s median” and then puts “visual count **band** 2–10 (references: 2)”. The measured median is 5.5 (`:50`, `reference-inventory.json`), or 7 if §8:222’s exclusion is applied; “2” is neither, and “three of eight carry none” is not a reference median. `:115` then requires “≥ the pinned reference median … on every reference-comparable axis”, which a band does not satisfy.

```diff
-  - **composition (measured against the reference set's median):** ... per-page visual count **band** 2–10 (references: 2), ...
+  - **composition (measured against the reference set):** ... per-page visual count **band** 2–10 (reference median 5.5 over the eight pages of §3.1a; direction `in-band`, pass iff 2 ≤ count ≤ 10; the band is not a median threshold), ...
```
```diff
-- A page built through the pipeline ... scores **≥ the pinned reference median (or ≤ for lower-is-better) on every reference-comparable axis**, ...
+- A page built through the pipeline ... scores **≥ the pinned reference median (or ≤ for lower-is-better; or inside the declared band for the count axis) on every reference-comparable axis**, ...
```

**3. Major — the axis families still misclassify byte weight and motion-with-consequence and omit reduced motion and the byte ceiling from the floors.**
Lines 113–115, 239, 145, 147, 128. `:114` lists “byte weight” and “motion-with-consequence” under composition measured against the median. `:239` says there is **no** byte-weight comparison against the reference set: it is an absolute ceiling (≤ 500 KB uncompressed). NP-9:147 says “the motion axis measures the contract, not the animation count”, which is an absolute contract, not a median; meanwhile the floors list `:113` omits reduced-motion/render equality and the byte ceiling entirely, so neither is in a gate list.

```diff
-  - **floors (absolute, never median-relative):** rest state, data contract, a11y equivalent, caption/caveat present, coverage assertion;
-  - **composition (measured against the reference set's median):** hero dominance (largest visual's share of visual ink), diagram primitive density, live-label density, per-page visual count **band** 2–10 (references: 2), byte weight, motion-with-consequence.
+  - **floors (absolute, never median-relative):** rest state, reduced-motion/no-JS render equality, data contract, a11y equivalent, caption/caveat present, coverage assertion, byte ceiling ≤ 500 KB uncompressed;
+  - **composition (measured against the reference set's median):** hero dominance (largest visual's share of visual ink), diagram primitive density, live-label density, per-page visual count **band** 2–10 (reference median 5.5; direction `in-band`).
+  - motion-with-consequence is a contract floor (R38), not a median axis; the reference set does not declare consequence contracts.
```

**4. Major — §6.1 is still not buildable as written for `live_canvas_exhibit` and `diagram_set`; a builder must invent fields the check rules require.**
Lines 159–165, 224, 143–147. Tracing the two classes:
- `live_canvas_exhibit`: the data schema is literally elided (`values…`). R38/NP-9:147 requires the contract to declare a “consequence event” **and a declared interval** for tier-B to observe a state delta; neither field exists in the row or in the step-4 item contract (`:224` lists only “motion (incl. consequence)”). R41/NP-5:143 requires an accessible name for informative items; the schema has only `question` and does not say it is the accessible name. “JS budget ≤ item ceiling” (`:164`) has no field in the item contract, no ceiling value, and no refusal code in R34–R43.
- `diagram_set`: the schema `{kind, nodes, edges, flow}` is a single graph, while the class and row say “1 section of **linked diagrams**” (`:165`) and the tier table says “one idea per diagram” (`:101`). There is no list wrapper and no link field. `kind` and `state` value vocabularies are undefined; `flow:[ids]` is required by the shape but meaningless for `contrast_pair`; R41 needs an accessible name and there is no `title`/`name` field; R40’s rule “row/point/state count matches the data” (`:142`) does not say whether a diagram is counted as nodes, edges, or nodes+edges. “≥4 live text labels **when it carries text**” (`:101`) is vacuous if every node/edge label is mandatory (“unlabelled edge” is planted negative `:165`).
- Also `validate.mjs` is said to refuse “a tier without its density floor” (`:109`), but only `diagram_set` has numeric floors (`:101`); `live_canvas_exhibit`, `plate` and `image_card` have none.

```diff
-| `live_canvas_exhibit` | 1 hero + 1 figure exhibit | `{frames:[{state,label,values…}], question, controls:[{id,label}]}` | ... | rAF only while visible and not reduced-motion; keyboard step/pause; pause on `visibilitychange`; JS budget ≤ item ceiling | ...
+| `live_canvas_exhibit` | 1 hero + 1 figure exhibit | `{title, question, frames:[{state,label,items:[{id,label,value}]}], controls:[{id:"play"|"pause"|"step",label}], motion:{consequence, interval_ms}, js_budget_bytes}`; `items` are defined per item JSON | ... | rAF only while visible and not reduced-motion; keyboard step/pause; pause on `visibilitychange`; `js_budget_bytes ≤ item ceiling` (`R44_JS_BUDGET_EXCEEDED`); `motion.interval_ms` is the R38 observation interval | ...
+| `diagram_set` | 1 section of linked diagrams | `{title, diagrams:[{kind:"arch_map"|"sequence_rail"|"state_ladder"|"contrast_pair", nodes:[{id,label,state}], edges:[{from,to,label}], flow:[ids]}], links:[{from,to,label}]}`; `flow` optional for `contrast_pair`; `state` from `tokens.state`; R40 count = total nodes + edges | ... 
```
and state in the item contract `:224` the fields `motion.interval_ms` and `js_budget_bytes`, plus a numeric density floor per advertised item (or explicit “floor not applicable” for raster cards).

**5. Blocker — image-card is advertised and counted in the acceptance while §6.1 says the class is blocked.**
Lines 103, 109, 133, 152, 178–179, 223, 226. `:103` puts 2 image cards in the tier table, `:109` requires `≥14 advertised items over 5 classes`, and `:178-179` says “Until an in-toolchain attestation exists, the image-card class ships with **no admitted raster** and the class is blocked rather than hand-waved.” Without admitted rasters the class has 12 items over 4 classes, so the Level 1 acceptance cannot be met. Separately, “≥14 advertised items” is an explicit catalogue-count gate, which contradicts NP-14:152 (“catalogue size is never a gate”), `:133`, and `:223` (“the catalogue count comes from [step 3] rather than from an arbitrary number”).

```diff
-| evidence | image card | 2 (`card_receipt`, `card_gallery`) | raster allowed, text never baked into pixels (NP-1) |
+| evidence | image card | 0 admitted; class blocked (`card_receipt`, `card_gallery` defined but not advertised) | raster allowed only once an in-toolchain `contains_text:false` attestation exists (§6.1); until then the class ships no raster |
```
```diff
-- `omp-kit site catalog --json` lists the tiered set (≥14 advertised items over 5 classes) with ...
+- `omp-kit site catalog --json` lists every unblocked item of the tier table (currently 12 items over 4 classes; 14 over 5 only when image-card attestation exists; the count is derived from the gap matrix and is never a gate), with ...
```
Update `:226` step 6 so image card is “blocked until attestation exists” rather than “build image card”.

**6. Major — the §5 `site check` acceptance enumeration omits R37/R38/R39 and leaves tier-B optional, so a page can pass check without those gates.**
Lines 111, 139, 144, 147, 115. `:111` enumerates (a)–(i): it never mentions `R37_TRIVIAL_ENCODING`, `R38_PURE_LOOP`, or `R39_RASTER_NOT_ADMITTED`; `:111` also gates tier-B behind optional `[--browser]` and only makes `--content` absent a nonzero exit. In the existing implementation (`scripts/site/check.mjs:264-283`), R17/tier-B runs only when `--browser` is passed; without it `runChecks` can return `ok:true` exit 0 with tier-B absent. A page with a classic “100 vs 104” bar chart, an unconsequence infinite loop, or no browser-tier rest-state/reduced-motion proof can pass the stated `check` acceptance.

```diff
-- `omp-kit site check --content <content.json> [--browser] <page.html>`: ... (i) runs the tier-B no-JS rest-state and reduced-motion render-equality checks. Without `--content`, provenance is `UNVERIFIED` and the gate exits nonzero. ...
+- `omp-kit site check --content <content.json> --browser <page.html>`: ... (i) runs the tier-B no-JS rest-state and reduced-motion render-equality checks; (j) refuses trivial encoding (`R37_TRIVIAL_ENCODING`); (k) refuses an unconsequence loop (`R38_PURE_LOOP`); (l) refuses any raster not emitted by an admitted image-card item (`R39_RASTER_NOT_ADMITTED`). Without `--content` provenance is `UNVERIFIED`; without `--browser` or with Playwright absent, every tier-B code is `UNVERIFIED`; either condition makes the gate exit nonzero.
```

**7. Major — the catalogue walk covers only svg/canvas/img; video, iframe and CSS rasters escape it.**
Lines 111(b), 140, vs `scripts/site/extract.mjs:235` (iterates `['svg','canvas','img','video','iframe']`) and `reference-inventory.json` (frankentui’s largest object is a 1198×816 video). §6.1:174 says check reads markup; a local committed `<video>`, `<iframe>`, `<object>`, `<embed>` or a CSS `url()` raster is not in the R34/R39/R36b walk and carries no rest state, equivalent, caption or catalogue provenance.

```diff
-walks every `<svg>/<canvas>/<img>` in output and refuses any not inside a renderer-emitted `data-visual="id@version"` root (`R34_VISUAL_NOT_IN_CATALOG`, `R34b_VISUAL_VERSION_UNKNOWN`);
+walks every `<svg>/<canvas>/<img>/<video>/<iframe>/<object>/<embed>` and every CSS `url()` raster in output and refuses any not inside a renderer-emitted `data-visual="id@version"` root (`R34_VISUAL_NOT_IN_CATALOG`, `R34b_VISUAL_VERSION_UNKNOWN`); a local media element is refused by `R44_MEDIA_NOT_ADMITTED` unless a catalogue item (with rest state, caption and equivalent) emits it.
```
Mirror the expanded list in NP-2:140.

**8. Major — R43 receipts are self-asserted; an author can satisfy three “non-author” receipts alone.**
Lines 150, 115, 201, 229. NP-12:150 defines the receipt with `reviewer` and `author` fields and `reviewer != author`; `site review record <page> --verdict … --reviewer …` (`:201`) takes the reviewer string from the caller. Nothing binds `reviewer` to an identity ledger or a session distinct from the author, and nothing requires the three receipts to be from distinct reviewers; three receipts written by the page author with three different `--reviewer` strings satisfy R43.

```diff
-... writes a receipt `{page_sha256, content_sha256, reviewer, author, verdict, cues, viewports, date}`; `reviewer != author`; ...
+... writes a receipt `{page_sha256, content_sha256, reviewer_id, reviewer_session, author_id, author_session, verdict, cues, viewports, date}` resolved from the harness identity ledger, not from free-text CLI strings; R43 refuses unless `reviewer_session != author_session` and, for Level 1, the three receipts carry three distinct `reviewer_id`s; ...
```

---

# Consistency defects in the integration

- **R35/R36 number collisions and missing cross-references.** `R35_RAW_MARKUP_IN_CONTENT` and `R35_SECTION_VISUAL_UNDECLARED` (`:111`, `:140`) share R35; `R36_OUTPUT_DRIFTED`, `R36b_VISUAL_SUBTREE_DRIFTED` and `R36_FILLER_VISUAL` (`:111`, `:140`, `:151`) share R36. `R35_SECTION_VISUAL_UNDECLARED` appears only at `:111(g)` and is absent from NP-13 `:151`. R37/R38/R39 appear in §6 but not in the §5 check list (objection 6). Step 5 `:225` orders “implement R34–R43” before step 9 `:229` defines the receipt schema R43 needs.
- **Promised verbs absent from ordered work.** `site migrate` is promised at `:197` and `:238` but has no §8 step; `site reference register/pin` is used by `score --reference-set` (`:112`) and step 8 `:228` says “register the reference-set digests”, but §7 `:195` lists only list/show/refresh/prune. `visual add/update/deprecate/retire`, `site doctor`, `site diff`, `spec show`, and reference refresh/prune appear in §7 `:185-211` with no bead in §8.
- **§4 loop is stale after the round-2 revisions.** `:87` still says `site score --reference <extract.json…>` while `:112`/`:200` reject unregistered extracts and require `--reference-set <registered-id>`. `:86` still promises check refuses “raster text”, which §6.1:174 says cannot be an HTML check. `:81` only says element coverage, while `:221` requires `visual_roots_recorded === visual_roots_total`.
- **Level 2 says “eight metrics” but the table has ten rows** (`:122-131` vs `:231-232`). `decisions_open` and `decision_findings_per_site` have no emitter or definition in the ledger step; `unreviewed_visuals` (`:131`) says `site review show --digest` joins against check visual roots, but the NP-12 receipt schema (`:150`) lists no visual root ids or visual source digests to join on.
- **`hero_dominance` has two thresholds.** `:114` makes it median-relative; `:130` fixes `≥ 25 % of visual ink` in Level 2, with no reference value or derivation for 25 recorded in §3.1a or `reference-inventory.json`.
- **Image-card `contains_text:false` is placed in content data** (`:167`) while the §6.1 boundary note (`:175-177`) says the attestation is recorded in the catalogue item. A content field is self-attestation; it should be item metadata only.
- **Exhibit placement conflict.** §5 `:100` puts both `hero_flow` and `hero_orbit` in tier `hero` and says “owns the fold”; §6.1 `:164` and §8 step 6 `:226` say “1 hero + 1 figure exhibit”. A builder must decide which item is the figure exhibit and whether it is hero-tier.
- **§6.1 “item(s) to start” mixes counts with placement.** `:164-167` has “1 hero + 1 figure exhibit”, “1 section of linked diagrams”, “1 card (gallery/section)” against tier item counts of 2, 4, 2 in `:100-104`.
- **Measurement drift left from the draft.** `:26` says the frankensqlite 1134×822 svg has 166 primitives; `:57` and `reference-inventory.json` say 126. `:58` describes mcpagentmail’s largest object as 1232×575 with 24 primitives; `reference-inventory.json` records the largest object as a 1295×644 canvas with `primitives: null`. `:74` cites `tierb.mjs:62-67` for the `animation-name:none` probe; the probe is at `scripts/site/tierb.mjs:85-90` (line 66 is the R17 judgment).
- **4 promoted vs 8 supported is not an arithmetic contradiction.** The tier table sums to exactly 14 (2+4+4+2+2), matching “≥14”; the conflict is policy (objection 5), not addition. The residual ambiguity is that step 4 `:224` re-admits all 8 v1 instruments as v2 items while `:109` says catalog lists the tiered set and `:102` says four are not catalogue-advertised; state whether `site catalog --json` returns only the 4 advertised instrument rows and how `visual show` resolves the other four.

# Verdict: converged or not

Not converged. The round-2 revisions are largely wired through the prose — R34–R43 now have gates in §6 and work in §5/§8, the tier table has replaced the count target, and §6.1 exists — but two blockers remain: the frozen reference set in §8 step 2 contradicts the eight-page set from which the 5.5 median and the band are derived, and the image-card class is simultaneously advertised in the 14-item/5-class acceptance and declared blocked by §6.1. Two gates can still pass without their outcome: `site check` accepts without `--browser` and without R37/R38/R39 in its acceptance enumeration, and R43 accepts self-issued receipts; the R34 walk also misses video/iframe/CSS rasters that the extractor itself records (`extract.mjs:235`) and that occur in the reference set itself. The §6.1 table still requires a builder to invent `consequence`/`interval_ms`, `js_budget_bytes`, accessible-name and diagram-list fields, and density floors for three of five classes. One more pass is justified only if it fixes those blockers, the scoring axis split, and supplies the missing fields and verb/step traces; otherwise this plan will be implemented into the same inconsistent gates.