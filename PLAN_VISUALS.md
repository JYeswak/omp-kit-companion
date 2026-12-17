# PLAN — Visuals: a template process and a contract-governed visual library

Mission: `visuals`. Status: draft (plan space). Owner: one integrator.

## 1. Mission anchor

Every visual on a ZestStream page — a diagram, a chart, a plate, a live canvas exhibit, an image card — is a **versioned library item** from one catalog. Content pins it as `{id, version}` (e.g. `compare_bars@2`); the catalog resolves that exact version, and a version is immutable once referenced by shipped content (a change is a new version; retire is `deprecated` for pinned readers, `removed` only after no pinned page references it, with `replaced_by`). The generator renders it from data with a contract: a rest state that draws without JS, motion that is opt-in and respects reduced motion, an accessible table or list equivalent generated from the same data, a caption that carries the caveat, a declared `what_it_shows` (for charts: the comparison the shape carries), a planted negative, and a refusal code when a page tries to use art that is not in the library. The visitor should be able to see and do what the feature demonstrates on every site we ship, without a review wave deciding it after the fact.

Consumers: any agent building a site through `omp-kit site`; the fleet's own pages (Beyond the Prompt and the companion pages for omp-kit, conveyor, skillgrowth, kitlib, cfs).

## 2. Scope clarifier

**Standing operating system goal (accretive).** The catalog grows: a new visual class is an addition to the spec, a new item is a catalog entry with its contract and planted negative. It does not close; it is measured by a rate that must stay green across sites.

## 3. Why this exists — the gap, measured

### 3.1 What the references actually carry (measured 2026-12-17)

`bun var/agent-tmp/visual-inventory.mjs` over six reference homepages at 1365×768 — every `<svg>` ≥ 200×120, every `<canvas>`, every `<img>`:

| site | inline svg | canvas | img | what the visuals are |
|---|---|---|---|---|
| frankenchemistry.com | 1 | 4 | 0 | hero canvas 874×676, three figure canvases 670×430 / 695×304 / 832×417, one figure svg 481×240 |
| asupersync.com | 7 | 0 | 0 | seven chapter diagrams 279×154, 3–9 primitives, 0–4 text labels, all `aria-hidden` |
| frankentui.com | 2 | 0 | 13 | 600×600 svg (29 primitives), 312×312 svg, twelve 240×150 card images |
| frankensqlite.com | 3 | 0 | 2 | 1134×822 inline svg (126 primitives, 40 live text labels), two 329×185 diagrams, two images |
| classic-patents.com | 0 | 0 | 0 | nothing ≥ 200×120 in the opening viewport |
| agent-flywheel.com | 0 | 0 | 1 | 124×124 avatar |

Three facts from the same extraction (`scripts/site/extract.mjs`): reference pages put **0–13 raster images** on screen, and **35–486 inline SVG elements** in the document; canvases run 0–4; the only big raster cards are gallery thumbnails.

So the library to build is **not a folder of PNGs**. It is the visual vocabulary a page is assembled from: live canvas exhibits, diagrams, plates (large labelled artwork), image cards, and the data instruments we already have.

### 3.1a What one page actually carries (per-visual extraction, 2026-12-17)

The extractor now records one record per rendered graphic ≥160×100 (kind, box, primitives, live
text labels, aria state, rest state, motion, and whether an equivalent sits beside it). Eight
reference homepages, Playwright, 1365×768, element coverage asserted:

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

Four facts this changes the plan:

- **The median page carries 5.5 large visuals, not 24.** Three of eight carry none. A catalogue
  count is not a page-ship condition; it is a library-completeness condition, and the page's own
  count is a **band** around 5.5 (2–10), not a floor.
- **Quality lives in one dense object.** The frankensqlite hero is 1134×822 with 126 primitives
  and 40 live labels; mcpagentmail's largest is a 1295×644 canvas (its 1232×575 svg carries 24
  primitives). A page is carried by its
  largest object, so **hero dominance** is a scored axis, and a diagram has a **density floor**.
- **No reference page puts an accessible equivalent beside its visuals** (median 0.00; only one
  reaches 0.25). Our accessibility floors must be **absolute**, never "≥ reference median" — a
  median comparison on that axis passes with nothing.
- **Decoration is legitimate when it is marked.** asupersync's seven chapter diagrams are all
  `aria-hidden`, and the median page hides 16.7 % of its visuals from assistive technology. The
  rule is not "expose everything"; it is "content is exposed, decoration is hidden, and the
  checker knows which is which."

### 3.2 What we have today

| piece | today | gap |
|---|---|---|
| instruments | 8 contracts in spec v1 (`state_machine`, `timeline_rail`, `ledger`, `compare_bars`, `meter`, `xy_plot`, `console`, `diff`), inline SVG, rest state, a11y equivalent | all data instruments; no live canvas exhibit, no diagram set, no plate, no image card |
| figures | `render.mjs:149` emits `f.svg` raw from `content.json`, caption only; `check.mjs` inspects only `<figure data-instrument>`; no canvas/visual provenance exists | **no contract, no id, no catalog, no data schema, no a11y equivalent, no refusal** — an ad-hoc SVG outside an instrument figure bypasses every check; the raw `svg` slot must be removed and the content schema closed |
| motion / reduced motion | `render.mjs:241` emits a blanket `animation-duration:.001ms!important` rule; it cannot stop a canvas rAF loop and does not satisfy tier-B R17's `animation-name:none` probe (`tierb.mjs:85-90`) | a canvas item can ship with unguarded rAF and no rest-frame equality check; R17 must be re-based on render-state equality under `emulateMedia({reducedMotion:"reduce"})` and JS disabled |
| archetypes | 8 in `grammar.json` (`hero`, `opener`, `claim`, `instrument_section`, `compare`, `ledger`, `gallery`, `close`) | no `site new <archetype>` scaffold verb; no mapping from archetype to required visual class |
| ranking | `extract.mjs` records aggregate counts (svg count, total paths, viewboxes, images) | no per-visual record (dimensions, primitives, text labels, role/aria, figure/caption, motion), so "as high as Jeffrey" cannot be measured |
| a shipped page | BTP `index.html`: 7 svg, 0 canvas, 3 img (1280×720 share cards with baked text — anti-pattern F6-01, critical), 8 figure | rasters of text; no live exhibit |

## 4. End-to-end loop

1. **Extract** — `omp-kit site extract <url>` records every content visual (class, box, primitives, live text labels, role/aria, figure/caption, motion) with an asserted **visual-root** coverage (`visual_roots_recorded === visual_roots_total`), plus provenance (url, fetched_at, extractor version, viewports, sha256).
2. **Diff** — the reference inventory is classified into classes; each class is compared with the catalogue.
3. **Spec** — each class becomes a spec item: data schema, rest state, motion contract (with consequence and interval), a11y equivalent, caption contract, refusal codes, executable planted negative, density floor. Spec version bumps.
4. **Build** — the item's renderer lives in `instruments.mjs` (or its successor module), emits inline SVG / canvas, is listed by `omp-kit site catalog` as `id@version`.
5. **Template** — `omp-kit site new <archetype>` scaffolds a `content.json` naming `id@version`; the archetype declares its required visual classes and its absent-visual fallback.
6. **Verify** — `omp-kit site check --content <content.json> --browser` refuses unknown ids and versions, raw markup, output drift, subtree drift, missing or mismatched equivalents, role/aria mismatches, trivial encodings, pure loops, unadmitted rasters or media, duplicate data sources, and missing no-JS / reduced-motion render equality. `site selftest` proves every refusal with a planted negative.
7. **Score** — `omp-kit site score --reference-set <registered-id> <page>` compares the built page with the **pinned** reference set on two axis families and an absolute weight ceiling; it prints its inputs and digests and exits nonzero on any failed axis.
8. **Review** — `omp-kit site review record` writes a receipt bound to the page and content digests, from a reviewer identity resolved by the harness (not a free-text string). Output feeds 1: any finding is either a content fix or a new spec item.

## 5. What done looks like

### Level 1 — capability (once)

**The catalogue is tiered, not counted.** A library is complete when it can carry a page of each
archetype at the references' density. Size is not a success measure (it is a forbidden vanity
metric); density is.

| tier | class | items | what earns the slot |
|---|---|---|---|
| hero | live canvas exhibit | 2 (`hero_flow` at fold scale, `figure_flow` at figure scale — same class and contract) | owns the fold (or its claim); rest state is the final frame at full label density; answers one question; density floor **≥15 primitives and ≥4 live labels when it carries text** (the focal floor, measured on the rest frame); `hero_flow` **min_h ≥ 360 px, js_budget_bytes ≤ 65536 (provisional — no JS-byte baseline exists in §3; step 6 re-baselines from the built items and step 8 publishes the measured distribution)**; `figure_flow` **min_h ≥ 280 px, ≤ 32768 (same provisional basis)** |
| explanation | diagram set | 4 (`arch_map`, `sequence_rail`, `state_ladder`, `contrast_pair`) | the frankensqlite-class object: **≥15 primitives and ≥4 live text labels** when it carries text (a joint floor — primitives alone do not pass); one idea per diagram; **min_h ≥ 240 px** |
| evidence | data instruments | 4 promoted (`ledger`, `compare_bars`, `xy_plot`, `console`) | data in, data out, sources named; density floor **not applicable — data-contract class** (the equivalent table IS the artifact; R40 counts its rows); min_h is the v1 contract's (`ledger` 240, `compare_bars` 160, `xy_plot` 220, `console` 160); the other four v1 instruments stay **supported and checked** but are not catalogue-advertised until a page needs them |
| evidence | image card | 2 (`card_receipt`, `card_gallery`) — **gated on step 0** | raster allowed, text never baked into pixels (NP-1); density floor **not applicable — raster card**; until the attestation tool (§6.1) exists these slots are placeholders and do **not** count toward Level-1 catalogue completeness |
| plate | plate | 2 (`plate_section`, `plate_close`) | large labelled artwork; informative or decorative (declared `role`); **≥4 live labels when it carries text; min_h ≥ 280 px (plate_section) / 240 px (plate_close)** |

Supported-but-not-advertised is a deliberate distinction: retiring a shipped v1 instrument is a
separate decision, never a silent deletion.

- `omp-kit site catalog --json` lists the tiered set (**≥12 advertised items over 4 classes** without image cards; **14 over 5 classes** once the step-0 attestation gate closes) with id, class, tier, data schema, rest state, motion contract, a11y equivalent, caption contract, density floor (or an explicit "not applicable — raster card"), refusal codes and planted negative; `site visual show <id>` prints one; `validate.mjs` refuses an incomplete item and a tier without its density floor.
- `omp-kit site new <archetype>` writes a passing `content.json` for every one of the 8 archetypes, **including its declared fallback** for an absent visual.
- `omp-kit site check --content <content.json> --browser <page.html>`: (a) re-renders content and refuses byte drift (`R44_OUTPUT_DRIFTED`); (b) walks every `<svg>/<canvas>/<img>/<video>/<iframe>/<object>/<embed>` and every CSS `url()` raster in output and refuses any not inside a renderer-emitted `data-visual="id@version"` root (`R34_VISUAL_NOT_IN_CATALOG`, `R34b_VISUAL_VERSION_UNKNOWN`); a local media element is refused by `R45_MEDIA_NOT_ADMITTED` unless a catalogue item emits it; (c) re-renders each visual root from its data and refuses subtree mismatch (`R44b_VISUAL_SUBTREE_DRIFTED`); (d) refuses raw `svg`/`html` keys in content (`R35_RAW_MARKUP_IN_CONTENT`); (e) proves fallback equivalence by data — row/point/state count matches the visual's data — not tag presence (`R40_EQUIVALENT_MISMATCH`), and the fallback is not hidden from AT; (f) refuses informative items that are `aria-hidden` and decorative items that are exposed without a name (`R41_ROLE_ARIA_MISMATCH`); (g) refuses a section declaring no visual without a reason (`R47_SECTION_VISUAL_UNDECLARED`) and filler art in a declared-none section (`R36_FILLER_VISUAL`); (h) refuses duplicate data sources on one page (`R42_DUPLICATE_VISUAL_DATA`); (i) runs the tier-B no-JS rest-state and reduced-motion render-equality checks; (j) refuses a trivial encoding (`R37_TRIVIAL_ENCODING`); (k) refuses a loop with no consequence contract (`R38_PURE_LOOP`); (l) refuses any raster or media not emitted by an admitted catalogue item (`R39_RASTER_NOT_ADMITTED`, `R45_MEDIA_NOT_ADMITTED`); (m) refuses a canvas exhibit over its `js_budget_bytes` (`R46_JS_BUDGET_EXCEEDED`). Without `--content`, provenance is `UNVERIFIED`; without `--browser` or with Playwright absent, every tier-B code is `UNVERIFIED`; either condition makes the gate exit nonzero. `site selftest` proves every code with a planted negative.
- `omp-kit site score --reference-set <registered-id> <page>` extracts the page with the same pinned extractor and the same viewport set used to capture the pinned references (each reference extract carries `url`, `fetched_at`, extractor version, viewport, `sha256`, coverage checks true; unregistered extracts require `--unpinned`, print `UNVERIFIED` and exit nonzero). It prints one JSON row per axis `{axis, family, direction, page_value, reference_median, threshold, verdict}` and exits nonzero on any below-threshold axis. Two axis families:
  - **floors (absolute, never median-relative):** rest state, reduced-motion / no-JS render equality, data contract, a11y equivalent, caption/caveat present, coverage assertion;
  - **weight (absolute ceiling, never median-relative):** the page document plus inlined assets ≤ 500 KB uncompressed, measured locally and deterministically — reference transfer bytes are excluded because they bundle framework JS our single HTML does not carry (§9);
  - **contract floor, not a median axis:** motion-with-consequence (`R38`) — the reference set declares no consequence contracts, so there is nothing to compare it against; and the declared focal visual's density (`focal_density`) — the reference set declares no focal visual;
  - **composition axes — each with its formula and its reference value**, both sides computed by the same extractor:

| axis | page formula | reference value (the median over the §3.1a pages that carry visuals; the three zero-visual pages contribute no ratio) | direction |
|---|---|---|---|
| `hero_dominance` | largest visual area ÷ sum of visual areas | **0.367** (asupersync 0.143, mcpagentmail 0.148, frankenchemistry 0.367, frankentui 0.453, frankensqlite 0.622) | ≥ |
| `focal_density` | primitives of the declared `focal` visual; live labels when it carries text — **a contract floor, not a median** (the reference set declares no focal visual, so 15/4 is the diagram floor) | — | ≥ |
| `diagram_primitive_density` | median primitives over `diagram_set` items on the page | 15 | ≥ |
| `live_label_density` | median live text labels over visuals that carry text | 3 (per-page label counts 0, 0, 3, 3, 17 → median 3) | ≥ |
| `visual_count_band` | count of visuals ≥160×100 | **5.5** (band 2–10 — `in-band`, not a median threshold) | in-band |

  Every row's `threshold` is written by `site score` as the formula, the reference value and the direction, so a reviewer can recompute it.
- A page built through the pipeline (starting with BTP; references are measurement inputs, not built pages) clears every contract floor and the weight ceiling, and scores **≥ the pinned reference median (or ≤ for lower-is-better, or inside the declared band for the count axis) on every reference-comparable axis**, with the score JSON, page digest, content digest and reference-set sha printed; three review receipts, each bound to the same page digest via `site review record` and each carrying a distinct `reviewer_id` whose session differs from the author's (resolved from the harness identity ledger, not a CLI string), are present and verified (`R43_REVIEW_RECEIPT_MISSING_OR_STALE`).
- Shipped in a cut and exercised from the installed binary (`site catalog`, `visual show`, `site new`, `site check`, `site score`, `site selftest`, `site review`).

### Level 2 — process (steady state, over the next ten sites built by ten different agents)

| metric | target | why this number |
|---|---|---|
| `decisions_open` | 0 | emitter: each `site render` writes `{site, item_id, field}` for every slot it could not fill; the metric is the count |
| `decision_findings_per_site` | 0 | emitter: `site review record` writes `{content_findings, decision_findings}` on the receipt; the metric is decision findings ÷ sites |
| `hand_fixes_per_site` | 0 | nobody edited output; the generator was correct — measured as `R44` drift refusals plus edits to rendered HTML between render and check, events emitted by `site render`/`site check` |
| `first_pass_yield` | ≥ 90 % | green on the first build — each `site check --content` run emits `{site, attempt, verdict, failed_codes, elapsed_s}` to the harness ledger |
| `time_to_first_green` | < 10 min (harness clock) | measured from the `site new` event to the first green `check` event in the same ledger; `site new` is a ledger emitter |
| `catalog_coverage` | 100 % of visuals on the page are catalog ids | emitter: `site check` writes the visual-root ids it accepted and the ones it refused; no ad-hoc art |
| `score_vs_reference` | ≥ 1.0 median on every **composition** axis; every **floor** and the weight ceiling absolute | emitter: `site score` writes one row per axis with value, reference and verdict |
| `visual_count_band` | 2–10 large visuals per page | emitter: the same `site score` rows (`visual_count_band`); the reference median is 5.5 and three of eight pages carry none; a floor invites filler |
| `focal_visual` | content declares exactly one `focal: "id@version"` (checked by `site check`); that visual clears the density floor; `hero_dominance` is a composition axis (formula and reference 0.367 above), never an absolute floor | emitter: `site check` for the declaration, `site score` for the density and dominance rows; asupersync's uniform seven diagrams hold ~14 % of ink each and are reference-parity, so a ≥25 % floor would both fail that page and reward a padded box with no idea in it |
| `unreviewed_visuals` | 0 | every visual in a created page had a non-author verdict; `site review show --digest` joins against `check` visual roots and counts unmatched ones |

**Vanity metrics explicitly forbidden in gates:** commit count, catalog size as a success proxy, animation count, "looks good" self-report, an unreviewed cohort, a visual count used as a *floor*.

## 6. Negative patterns (what is refused, and by what)

| # | negative pattern | why it fails | refusal / gate |
|---|---|---|---|
| NP-1 | Image of text; labels baked into a raster (F6-01) | unreadable at display scale, cannot reflow or translate, fails WCAG 1.4.5 | rasters enter only through an admitted image-card item whose catalog entry records `contains_text:false` with the attestation tool and version; `check` refuses any `<img>` or SVG `<image>` not emitted by that item (`R39_RASTER_NOT_ADMITTED`) |
| NP-2 | Ad-hoc pasted SVG/canvas/img/video in content or output | bypasses contract, a11y, planted negative; cannot be ranked | content schema closed (`R35_RAW_MARKUP_IN_CONTENT`); the output check walks every visual root and every CSS `url()` raster (`R34_VISUAL_NOT_IN_CATALOG`), verifies id@version (`R34b_VISUAL_VERSION_UNKNOWN`), re-renders each item and compares the subtree (`R44b_VISUAL_SUBTREE_DRIFTED`) — a `data-visual` attribute on hand-written markup is not proof |
| NP-3 | Figure with no data contract or rest state | the object cannot render without JS; no defined failure | schema + tier-B no-JS check: visual root box non-empty, primitives ≥ item minimum, rest frame equals the declared rest state (`R16_INSTRUMENT_NO_REST_STATE`) |
| NP-4 | Graphic with no accessible equivalent | screen-reader user gets a run-on sentence or nothing (F7-02) | fallback generated by the item renderer from the same data; check proves row/point/state count matches the data (`R40_EQUIVALENT_MISMATCH`) and the fallback is not hidden from AT — an empty `<pre>` or an unrelated table no longer passes |
| NP-5 | Decorative graphic exposed to AT, or informative graphic hidden from AT | unnamed graphic (F6-02) or the AT user loses data | item declares `role: decorative|informative`; decorative ⇒ `aria-hidden="true"`; informative ⇒ accessible name + equivalent required and `aria-hidden` refused (`R41_ROLE_ARIA_MISMATCH`) |
| NP-6 | Chart that adds nothing over the numbers (linear 13× bar pair) | the shape says "one big bar, one invisible bar" (F7-04) | item declares `what_it_shows`; linear-scale contract refuses when `max/min < 2` or the spread is inside the declared noise band unless the encoding is declared `ratio|delta|log` (`R37_TRIVIAL_ENCODING`); planted negative: series 100 vs 104 |
| NP-7 | Motion that hides the rest state, or ignores reduced motion | no-JS and reduced-motion readers land on a broken frame | per-item motion contract; tier-B renders with JS disabled and with `reducedMotion:"reduce"` and asserts the same state as the rest frame; a canvas item must branch on `matchMedia` and pause offscreen and on hidden tab — a blanket CSS rule is not proof (`R17_NO_REDUCED_MOTION`, re-based) |
| NP-8 | The same data drawn twice on one page | redundancy that costs bytes and attention (F9-01) | each visual root carries `data-source` (content JSON pointer + digest); check refuses two roots with the same source digest unless one is declared `inset|legend` of the other (`R42_DUPLICATE_VISUAL_DATA`) |
| NP-9 | Motion as atmosphere — a loop with no consequence | "more motion = liveness" was the failure that produced the previous waves of review | infinite CSS/JS loops refused unless the item contract declares the consequence event and tier-B observes the state delta at the declared interval (`R38_PURE_LOOP`); the motion axis measures the contract, not the animation count — frankentui ships infinite `ping`/`pulse` animations and must not score higher for them |
| NP-10 | Self-reported score / comparison without a pinned reference extract | the 10-minute bar passed on an agent's own word | `score` accepts only registered reference sets (url, fetched_at, extractor version, viewport, sha256, coverage true), extracts the page itself, prints its inputs and digests, and carries a planted negative per axis; an unregistered input is `UNVERIFIED` and exits nonzero |
| NP-11 | Hand-edited output | the generator was wrong and nobody fixed it | `render` embeds a content digest and renderer version; `check --content` re-renders and refuses byte drift (`R44_OUTPUT_DRIFTED`); without `--content` provenance is `UNVERIFIED`; a drift files a bead |
| NP-12 | Unreviewed candidate cohort | a page without a non-author pass cannot close | `site review record` writes a receipt `{page_sha256, content_sha256, reviewer_id, reviewer_session, author_id, author_session, visual_root_ids, source_digests, verdict, cues, viewports, date}` — identities resolved from the harness identity ledger, never a free-text CLI string; `R43_REVIEW_RECEIPT_MISSING_OR_STALE` refuses unless `reviewer_session != author_session`, the count is met (≥1 per page, 3 for Level 1), and the three Level-1 receipts carry three distinct `reviewer_id`s |
| NP-13 | Filler art added so a section has "an artifact" | R22 + NP-8 jointly forced a visual into every section; the references do not do this (classic-patents ships none above the fold) | a section may declare `visual: none` **with a reason** else `R47_SECTION_VISUAL_UNDECLARED`; art added to a declared-none section is refused (`R36_FILLER_VISUAL`) |
| NP-14 | A count used as a quality proxy | 24 thin items pass a floor; the references carry 5.5 large visuals with one dense hero | per-page visual count is a **band** 2–10, catalogue size is never a gate |
| NP-15 | Accessibility compared to the reference median | the reference median for an accessible equivalent is 0.00 | accessibility axes are absolute floors; only composition axes are median-relative |

## 6.1 Class contracts — specified enough to build

Round 2 (DeepSeek) objected that the four new classes were *named, not specified*: no data schema,
rest state, motion contract, equivalent, caption, or planted negative, so "build the four classes"
would reopen plan space. Each class now arrives with those fields; the per-item JSON lives in spec v2
and `validate.mjs` refuses an item missing any of them.

| class | item(s) to start | data schema (shape) | rest state | motion / JS | a11y equivalent | caption | planted negative |
|---|---|---|---|---|---|---|---|
| `live_canvas_exhibit` | 2 items: `hero_flow` (hero tier, fold scale) and `figure_flow` (hero tier, figure scale) | `{title, question, frames:[{state,label,items:[{id,label,value}]}], controls:[{id:"play"\|"pause"\|"step",label}], motion:{consequence, interval_ms}, js_budget_bytes}`; `title` is the accessible name required by R41 | static inline SVG final frame; `<canvas>` absent or hidden until motion opt-in | no animation frames while offscreen, in a hidden tab, or under reduced motion (observed by tier-B; the mechanism is unspecified); keyboard step/pause path exists; `motion.interval_ms` is the R38 observation interval; `js_budget_bytes` over the item ceiling is `R46_JS_BUDGET_EXCEEDED` | ordered list of states with the values each shows, same data source as the canvas | required, states caveat / model limits | canvas replaces rest SVG; frames observed while hidden or under reduced motion; no keyboard path |
| `diagram_set` | 4 items to start (`arch_map`, `sequence_rail`, `state_ladder`, `contrast_pair`), one idea per diagram | `{title, kind, nodes:[{id,label,state}], edges:[{from,to,label}], flow:[ids]}`; `state` drawn from `tokens.state`; `flow` optional for `contrast_pair`; `title` is the accessible name R41 requires; the R40 equivalent count is **total nodes + edges** | static SVG bytes that are byte-identical across renders (the layout method is the implementer's; the nondeterminism is banned, not the tool) | opt-in edge reveal once; reduced motion shows all | nested list of nodes and labelled edges; R40 count formula: nodes + edges | required | unlabelled edge; empty nodes; a one-node diagram; under the joint density floor (≥15 primitives **and** ≥4 live text labels when it carries text) |
| `plate` | 1 labelled artwork plate | `{labels:[{id,text,x,y}], subject, callouts:[{ids,text}]}` | static artwork at full label density; a raster enters only as an admitted image-card asset, never with baked text | none, or one-time callout reveal | informative plate: list of labels and callout meanings; decorative plate (`aria-hidden`): no equivalent and no caption beyond the section's own | informative plate: required caveat | baked text in raster; overlapping labels; empty callouts on an informative plate |
| `image_card` | 1 card (gallery/section) | `{asset_id, alt, caption, credit, aspect}`; the `contains_text:false` attestation and sha + licence live in the **catalogue item**, never in content | local committed asset; fixed aspect box; no remote src (`R09`) | none | alt text mandatory + caption | required with credit | raster with baked text; missing alt; remote src; asset not in catalogue |

**R40 equivalent count, per class** (the row/point/state count the checker compares against the item's own data): `live_canvas_exhibit` = frames; `diagram_set` = nodes + edges; `plate` = labels + callouts; `image_card` = alt + caption present; instruments = the v1 convention in `instruments.json` (table rows for `ledger`/`compare_bars`, points for `xy_plot`, transcript lines for `console`). **Every chart-class item** (the instruments and `contrast_pair`, `compare_bars`, `xy_plot`) declares `encoding: linear|ratio|delta|log` and `noise_band: {min,max}` — declared by the **item**, never by content; unset `noise_band` means R37 applies on `max/min` alone.

Two boundaries this table settles:

- **`plate` vs `diagram_set`**: a diagram states a structure (nodes, edges, flow); a plate is labelled
  artwork whose labels annotate one subject. A plate may be `aria-hidden` when it is decorative —
  and a decorative plate is not charged the informative price (no equivalent, no caption beyond its
  section). A diagram is informative and may not be hidden.
- **Fallback artifact schema** (what M6 asked for): every archetype declares, per required visual
  class, a `fallback` entry `{on: "absent", claim: <one sentence the section then states in prose>,
  data: "none" | <pointer>}`. When the visual is absent the renderer emits a prose block carrying
  that claim and a link to the data, and `site check` refuses a section whose declared fallback is
  empty. The fallback is therefore a built, checked artifact, not a comment.
- **Image-card admission (NP-1) cannot be an HTML check.** The checker reads markup, not pixels, and
  the plan adds no vision dependency. A raster enters the catalogue once, with an attested
  `contains_text:false` and the attestation tool + version recorded in the item; `check` refuses any
  `<img>` or SVG `<image>` not emitted by an admitted image-card item (`R39_RASTER_NOT_ADMITTED`).
  Until an in-toolchain attestation exists, the image-card class ships with **no admitted raster**
  and the class is blocked rather than hand-waved.

## 7. Verbs (step 2b sweep)

| verb | noun | actor | sweep |
|---|---|---|---|
| `omp-kit site catalog [--json] [--class <c>]` | visual item (list/filter) | worker, director | nouns × lifecycle |
| `omp-kit site visual show <id[@version]>` | visual item (get) | worker | nouns × lifecycle |
| `omp-kit site visual add <item.json>` | visual item (create/version) | worker | nouns × lifecycle |
| `omp-kit site visual update <id> --bump <major\|minor>` | visual item (new version) | worker | nouns × lifecycle |
| `omp-kit site visual verify <id[@version]> [--data <json>]` | item contract + executable negative (prove) | worker, verifier, CI | actor walk |
| `omp-kit site visual render <id[@version]> --data <json> [--out <html>]` | standalone item render (preview) | worker | actor walk |
| `omp-kit site visual deprecate <id[@version]> [--replaced-by <id>]` | visual item (deprecate) | director | nouns × lifecycle |
| `omp-kit site visual retire <id[@version]>` | visual item (remove; refuses while pinned) | director | nouns × lifecycle |
| `omp-kit site spec show [--json]` / `site spec validate` | spec (read/validate) | worker, CI | day-2 ladder |
| `omp-kit site extract <url\|file> --out <json>` | reference extract (create, with provenance + digest) | worker | actor walk |
| `omp-kit site reference list` / `show <id>` / `refresh <id>` / `prune <id>` | reference extract store (list/get/update/remove) | worker, director | nouns × lifecycle |
| `omp-kit site new <archetype> --out <dir>` | content (create, naming id@version) | worker | actor walk |
| `omp-kit site migrate <site-dir> --to <spec/version>` | content (upgrade) | site maintainer, worker | day-2 ladder |
| `omp-kit site reference register <extract.json> --set <id>` | reference set (pin) | director | nouns × lifecycle |
| `omp-kit site render <content.json> <out.html>` | page (create; embeds digests) | worker | actor walk |
| `omp-kit site check --content <content.json> --browser <page>` | verdict (check incl. re-render equality; `--browser` is required for a passing verdict — the flag is not optional for gating) | worker, verifier | failure modes |
| `omp-kit site score --reference-set <id> <page>` | score (measure + inputs/digests) | verifier | actor walk |
| `omp-kit site review record <page> --verdict …` / `site review show --digest <sha>` | review receipt (create/get/verify; identity resolved by the harness, no `--reviewer` option) | reviewer (non-author), verifier | actor walk |
| `omp-kit site report --cohort <id>` | cohort metrics (read from ledger) | director, chief tick | day-2 ladder |
| `omp-kit site selftest [--item <id>]` | planted negatives (verify code and item coverage) | verifier, CI | failure modes |
| `omp-kit site doctor [--fix]` | spec + catalogue + reference-store integrity (health) | CI, worker | day-2 ladder |
| `omp-kit site diff <before.html> <after.html>` | page (compare regression) | verifier | day-2 ladder |

Actors: worker, director, verifier, reviewer (non-author, never the page author), site maintainer, CI.
Gaps to build: `catalog`, `visual add/show/update/deprecate/retire/verify/render`, `spec show/validate`,
`extract` as a verb (wrapping the same `scripts/site/extract.mjs` implementation, not a fork),
reference-store verbs, `new`, `migrate`, render digest, `check --content`, `score` with pinned
reference set, `review record/show`, `report`, `selftest --item`, `doctor`, `diff`.

Caption and caveat contract (row 3 of the loop, `caption` field of every item). Every caption carries
four slots: (1) the measured claim with value and units; (2) the source pointer; (3) one sentence
saying what the shape shows, linked to the item's `what_it_shows`; (4) a caveat pointer — what the
visual does not show. The immediately-following note, when used, has a 50-word ceiling and addresses
slot (4) in its own words. `site check` enforces: caption ≤ 30 words, note ≤ 50 words, a comparison
names its comparator (a registered reference extract id where the comparison is against the
reference set, otherwise the named source), and superlatives match a closed token list in the spec
(each hit needs a number in the same caption; the non-author review cue confirms the number earns
the adjective). Banned constructions remain the invented analogy and the unattributed comparison.

**Readability rule.** The reader should be able to grasp each section's point from its heading, its
visual's labels, and its caption alone — body prose is the backup, not the carrier. Grasp is judged
by a non-author, never by the checker: `site review record` ships a `triad` cue, and a `pass` verdict
requires the receipt's `cues` to confirm the heading/labels/caption triad carries the section's point
without the body. A caption that merely restates adjacent body prose fails the cue (rework, not a
refusal code) — and no item clears it by adding primitives, words, or ink.

## 8. Ordered work (beads outline)

0. **Image-text attestation tool (step 0)** — nominate the in-toolchain attestation (OCR/vision tool + version) that records `contains_text:false`, or formally defer the image-card class out of Level 1. Nothing else in Level 1 may depend on an admitted raster until this step closes; until then the two image-card slots are placeholders that do not count toward catalogue completeness, and Level 1 reads 12 items over 4 classes. The tier validator contract holds for every advertised item: hero and plate carry numeric floors; instruments and image cards carry an explicit "not applicable" with its reason.
1. **Extractor record schema v2 + visual-root contract** — define the versioned extract schema: one record per visual (visual root selector/definition, box, primitives, live-text labels, role/aria, figure/caption, motion, source digest) and the provenance fields (`url`, `fetched_at`, `extractor_version`, viewports, `sha256`); assert visual coverage (`visual_roots_recorded === visual_roots_total`), not only element coverage. The scoring viewport set must match tier-B's. **Schema frozen before any reference is stored.** Ship `site extract`.
2. **Class taxonomy + reference inventory + the reference store** — classify into classes using criteria in the spec; run the pinned extractor on the frozen reference set: **the eight §3.1a homepages, including the three zero-visual pages** (they set the lower end of the count band and are the evidence for NP-13); exclude only non-homepages such as the spec-evolution-lab page, and document that exclusion; store extracts with provenance and sha; **publish the median table** every score axis is measured against, including each composition axis's formula and reference value (§5); derive the **archetype → required visual class** incidence from the extracts and record it in the spec (`measured_basis` style, as `grammar.json` already does); ship `site reference list/show/refresh/prune`.
3. **Gap matrix** — our current pages (BTP and companions) and the archetype→class map vs the catalogue; each gap names the class, the page, and the item count the class needs. The tier table in §5 is the starting derivation; the gap matrix revises it, and the catalogue count comes from it rather than from an arbitrary number.
4. **Spec v2 item contract + v1 instrument admission + the item lifecycle verbs** — `{id, version, class, tier, role, data schema, rest state, motion (incl. consequence and interval), a11y equivalent contract, caption contract, what_it_shows, encoding (linear|ratio|delta|log) and noise_band {min,max} on every chart-class item (declared by the ITEM, not by content; unset noise_band means R37 applies on max/min only), refusals, executable planted negative, density floor (or an explicit "not applicable" for raster cards or a data-contract class), min size, js_budget_bytes where a canvas is involved}`; `site spec validate` refuses an incomplete item; **re-admit the 8 v1 instruments as v2 items** with unchanged render contracts plus caption/refusal/negative fields, and state that `site catalog --json` advertises the four promoted instrument rows while `site visual show <id>` resolves all eight; ship `site catalog`, `site visual add/show/update/deprecate/retire/render`, `site spec show/validate` (`visual verify` and `selftest --item` belong to step 5 — they verify codes that do not exist until then).
5. **Renderer and gate changes — the NP gates, then the verification verbs that depend on them** — remove the raw `svg` slot and close the content schema; emit `data-visual="id@version"`, `data-source`, content digest, renderer version; implement R34–R42 and R44–R47 (R43 belongs to step 9) and the DOM-level visual walk with re-render subtree equality over svg, canvas, img, video, iframe, object, embed and CSS `url()` rasters; re-base R17 on no-JS / reduced-motion render-state equality and drop the blanket CSS as proof; per-item executable negatives; `check --content --browser`. **Then** ship `site visual verify` and `site selftest --item` — they verify codes that do not exist until this step.
6. **Build the missing classes** (parallelizable among classes once step 5's contract exists) — live canvas exhibit (`hero_flow`, `figure_flow`), the four diagram items, and the two plates, each per §6.1 with executable planted negatives. Diagrams must clear the joint density floor (≥15 primitives **and** ≥4 live text labels when the diagram carries text): an item under it is refused as thin, not shipped as a placeholder. The image-card class stays blocked until step 0 closes.
7. **Template process** — `site new <archetype>` scaffolds content naming `id@version`; archetype declarations come from step 2; each archetype declares its absent-visual fallback; `site check` enforces both, and a section may declare `visual: none` with a reason (NP-13).
8. **Ranking instrument** — `site score` with the pinned reference set, the scoring viewport set, the two axis families, per-axis planted negatives, JSON rows with value/median/threshold, and exit codes; pin the reference-set digests with `site reference register`.
9. **Review protocol + receipts** — `site review record/show`; the receipt schema bound to page + content digest, harness-resolved `reviewer_id` and `reviewer_session` (distinct from the author's), cues, viewports, and the visual-root ids and source digests `unreviewed_visuals` joins against; `R43` check and verification command.
10. **Content migration, then rebuild BTP through the library** — `site migrate` moves v1 content to v2 first (this step owns the verb); then no ad-hoc SVG, no raw `svg` slot; `check --content` green, `score` pass on all axes, three verified non-author receipts on the exact bytes. (The three raster share cards are OG social images, a separate spec surface — replacing them is tracked there, not hidden in this step.)
11. **One integrator cold-start site + metrics emission** — `site report` ledger fed by `site new`, render, check, score and review events (every Level-2 metric names its emitter, including `decisions_open` and `decision_findings_per_site`), and the receipt carries the visual-root ids and source digests `unreviewed_visuals` joins against; harness clock; fix harness defects **before** the cohort, so a systemic defect is not multiplied tenfold.
12. **Ten cold-start sites by ten agents** — cohort run; the chief tick reports the ten Level-2 metrics from `site report`; a finding reopens the spec.
13. **Day-2 ladder** — `site doctor --fix` (spec, catalogue and reference-store integrity) and `site diff <before> <after>` (regression between two builds), after the first cohort has produced something to maintain.
14. **Gated image-card admission** — only once step 0 nominates an attestation tool: build `card_receipt`/`card_gallery`, run the attestation, admit one asset, and let Level 1 read 14 items over 5 classes.

## 9. Out of scope

- No stored golden PNGs: the browser tier measures five live viewports in a real browser; there is no committed screenshot artifact class today (J-2026-12-17-03 has nothing to register). If goldens are added later they get an owner, byte ceiling, retention and census coverage first.
- No new dependency for image generation; diagrams, exhibits and plates are SVG/Canvas produced by the generator. Image cards use committed local assets admitted through the catalogue with recorded provenance/licence and a `contains_text:false` attestation; the attestation tool must already be in the toolchain or the class ships with no admitted raster (§6.1).
- No change to the release path or the spec-v1 instruments' rendering contracts; v2 is additive at the item layer (re-admission, versioning, caption/refusal/planted-negative metadata, and the gate checks around them), and v1 content migrates via `site migrate`, not by re-interpretation.
- No byte-weight comparison against the reference set: reference transfer bytes include framework bundles our single generated HTML does not carry, so the axis is an absolute ceiling (≤ 500 KB uncompressed for the page document plus inlined assets), not a median.
- The reference median over the frozen set of the eight §3.1a homepages is a descriptive parity target, not a statistical claim.
