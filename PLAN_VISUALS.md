# PLAN — Visuals: a template process and a contract-governed visual library

Mission: `visuals`. Status: draft (plan space). Owner: one integrator.

## 1. Mission anchor

Every visual on a ZestStream page — a diagram, a chart, a plate, a live canvas exhibit, an image card — is a **versioned library item** from one catalog. The generator renders it from data with a contract: a rest state that draws without JS, motion that is opt-in and respects reduced motion, an accessible table or list equivalent, a caption that carries the caveat, a planted negative, and a refusal code when a page tries to use art that is not in the library. The visitor should be able to see and do what the feature demonstrates on every site we ship, without a review wave deciding it after the fact.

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
| frankensqlite.com | 3 | 0 | 2 | 1134×822 inline svg (166 primitives, 40 text labels), two 329×185 diagrams, two images |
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
  and 40 live labels; mcpagentmail's is 1232×575 with 24 primitives. A page is carried by its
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
| figures | `render.mjs:149` emits `f.svg` raw from `content.json`, caption only | **no contract, no id, no catalog, no data schema, no a11y equivalent, no refusal** — an ad-hoc SVG bypasses every check |
| archetypes | 8 in `grammar.json` (`hero`, `opener`, `claim`, `instrument_section`, `compare`, `ledger`, `gallery`, `close`) | no `site new <archetype>` scaffold verb; no mapping from archetype to required visual class |
| ranking | `extract.mjs` records aggregate counts (svg count, total paths, viewboxes, images) | no per-visual record (dimensions, primitives, text labels, role/aria, figure/caption, motion), so "as high as Jeffrey" cannot be measured |
| a shipped page | BTP `index.html`: 7 svg, 0 canvas, 3 img (1280×720 share cards with baked text — anti-pattern F6-01, critical), 8 figure | rasters of text; no live exhibit |

## 4. End-to-end loop

1. **Extract** — `omp-kit site extract <url>` records every content visual (class, box, primitives, text labels, role/aria, figure/caption, motion) on a reference page with an asserted element coverage.
2. **Diff** — the reference inventory is classified into visual classes; each class is compared with the catalog.
3. **Spec** — each class becomes a spec item: data schema, rest state, motion opt-in, a11y equivalent, caption contract, refusal codes, planted negative. Spec version bumps.
4. **Build** — the item's renderer lives in `instruments.mjs` (or its successor module), emits inline SVG / canvas, is listed by `omp-kit site catalog`.
5. **Template** — `omp-kit site new <archetype>` scaffolds a `content.json` that names catalog ids; the archetype declares which visual classes it needs.
6. **Verify** — `omp-kit site check` refuses unknown ids, missing rest states, missing equivalents, ad-hoc SVG, raster text; `site selftest` proves every refusal with a planted negative.
7. **Score** — `omp-kit site score --reference <extract.json…>` compares the built page's visual inventory with the references on named axes.
8. **Review** — a non-author pass on the rendered page (desktop and phone screenshots), verdict with cues. Output feeds 1: any finding is either a content fix or a new spec item.

## 5. What done looks like

### Level 1 — capability (once)

**The catalogue is tiered, not counted.** A library is complete when it can carry a page of each
archetype at the references' density. Size is not a success measure (it is a forbidden vanity
metric); density is.

| tier | class | items | what earns the slot |
|---|---|---|---|
| hero | live canvas exhibit | 2 (`hero_flow`, `hero_orbit`) | owns the fold; rest state is the final frame at full label density; answers one question |
| explanation | diagram set | 4 (`arch_map`, `sequence_rail`, `state_ladder`, `contrast_pair`) | the frankensqlite-class object: **≥15 primitives**, **≥4 live text labels** when it carries text, one idea per diagram |
| evidence | data instruments | 4 promoted (`ledger`, `compare_bars`, `xy_plot`, `console`) | data in, data out, sources named; the other four v1 instruments stay **supported and checked** but are not catalogue-advertised until a page needs them |
| evidence | image card | 2 (`card_receipt`, `card_gallery`) | raster allowed, text never baked into pixels (NP-1) |
| plate | plate | 2 (`plate_section`, `plate_close`) | large labelled artwork; decorative and `aria-hidden` unless it states a claim |

Supported-but-not-advertised is a deliberate distinction: retiring a shipped v1 instrument is a
separate decision, never a silent deletion.

- `omp-kit site catalog --json` lists the tiered set (≥14 advertised items over 5 classes) with id, class, tier, data schema, rest state, motion contract, a11y equivalent, caption contract, density floor, refusal codes and planted negative; `site visual show <id>` prints one; `validate.mjs` refuses an incomplete item and a tier without its density floor.
- `omp-kit site new <archetype>` writes a passing `content.json` for every one of the 8 archetypes, **including its declared fallback** for an absent visual.
- `omp-kit site check` refuses a page whose figure is not a catalog id (`R34_VISUAL_NOT_IN_CATALOG`), a section that declares no visual without a reason (`R35_SECTION_VISUAL_UNDECLARED`), and filler art added to satisfy a section (`R36_FILLER_VISUAL`); `site selftest` proves each with a planted negative.
- `omp-kit site score` compares one built page with ≥ 6 reference extracts and prints one row per axis in two families:
  - **floors (absolute, never median-relative):** rest state, data contract, a11y equivalent, caption/caveat present, coverage assertion;
  - **composition (measured against the reference set's median):** hero dominance (largest visual's share of visual ink), diagram primitive density, live-label density, per-page visual count **band** 2–10 (references: 2), byte weight, motion-with-consequence.
- A reference page built through the pipeline clears every floor and scores **≥ the reference median on every composition axis**, confirmed by 3 non-author passes on the same bytes.
- Shipped in a cut and exercised from the installed binary (`site catalog`, `visual show`, `site new`, `site check`, `site score`, `site selftest`).

### Level 2 — process (steady state, over the next ten sites built by ten different agents)

| metric | target | why this number |
|---|---|---|
| `decisions_open` | 0 | the renderer never had to guess |
| `hand_fixes_per_site` | 0 | nobody edited output; the generator was correct |
| `decision_findings_per_site` | 0 | review found content problems only |
| `first_pass_yield` | ≥ 90 % | green on the first build |
| `time_to_first_green` | < 10 min (harness clock) | cheap enough that agents actually use it |
| `catalog_coverage` | 100 % of visuals on the page are catalog ids | no ad-hoc art |
| `score_vs_reference` | ≥ 1.0 median on every **composition** axis; every **floor** absolute | parity or better on composition, absolute on accessibility — the reference median for a11y equivalents is 0.00 |
| `visual_count_band` | 2–10 large visuals per page | the reference median is 5.5 and three of eight pages carry none; a floor invites filler |
| `hero_dominance` | largest visual ≥ 25 % of visual ink | quality lives in one dense object |
| `unreviewed_visuals` | 0 | every visual in a created page had a non-author verdict |

**Vanity metrics explicitly forbidden in gates:** commit count, catalog size as a success proxy, animation count, "looks good" self-report, an unreviewed cohort, a visual count used as a *floor*.

## 6. Negative patterns (what is refused, and by what)

| # | negative pattern | why it fails | refusal / gate |
|---|---|---|---|
| NP-1 | Image of text; labels baked into a raster (F6-01) | unreadable at display scale, cannot reflow or translate, fails WCAG 1.4.5 | refuse an `<img>`/raster whose pixels contain readable text; text must be live |
| NP-2 | Ad-hoc pasted SVG in content | bypasses contract, a11y, planted negative; cannot be ranked | `R34_VISUAL_NOT_IN_CATALOG` |
| NP-3 | Figure with no data contract or rest state | the object cannot render without JS; no defined failure | `R16`-class refusal |
| NP-4 | Graphic with no accessible equivalent | screen-reader user gets a run-on sentence or nothing (F7-02) | require a table/list equivalent with the figure |
| NP-5 | Decorative graphic exposed to assistive tech | unnamed graphic (F6-02) | `aria-hidden`/role check |
| NP-6 | Chart that adds nothing over the numbers (linear 13× bar pair) | the shape says "one big bar, one invisible bar" (F7-04) | refuse trivial encoding; require log/ratio/delta encoding |
| NP-7 | Motion that hides the rest state, or ignores reduced motion | no-JS and reduced-motion readers land on a broken frame | rest-state + `prefers-reduced-motion` check |
| NP-8 | The same data drawn twice on one page | redundancy that costs bytes and attention (F9-01) | duplicate-representation refusal |
| NP-9 | Motion as atmosphere — a loop with no consequence | "more motion = liveness" was the failure that produced the previous waves of review | each item's motion contract names the state change or question it reveals and its rest frame; a pure loop is refused |
| NP-10 | Self-reported score / comparison without a reference extract | the 10-minute bar passed on an agent's own word | score reads a harness measurement and a stored extract only |
| NP-11 | Hand-edited output | the generator was wrong and nobody fixed it | the rendered file is never edited by hand; a hand edit is a generator bug and files a bead |
| NP-12 | Unreviewed candidate cohort | a page without a non-author pass cannot close | review receipt bound to the exact digest |
| NP-13 | Filler art added so a section has "an artifact" | R22 + NP-8 jointly forced a visual into every section; the references do not do this (classic-patents ships none above the fold) | a section may declare `visual: none` **with a reason**, checked; art added to a declared-none section is refused (`R36_FILLER_VISUAL`) |
| NP-14 | A count used as a quality proxy | 24 thin items pass a floor; the references carry 5.5 large visuals with one dense hero | per-page visual count is a **band** 2–10, catalogue size is never a gate |
| NP-15 | Accessibility compared to the reference median | the reference median for an accessible equivalent is 0.00 | accessibility axes are absolute floors; only composition axes are median-relative |

## 7. Verbs (step 2b sweep)

| verb | noun | actor | sweep |
|---|---|---|---|
| `omp-kit site catalog [--json]` | visual item (list) | worker, director | nouns × lifecycle |
| `omp-kit site visual show <id>` | visual item (get) | worker | nouns × lifecycle |
| `omp-kit site visual retire <id>` | visual item (retire) | director | nouns × lifecycle |
| `omp-kit site extract <url> --out <json>` | reference extract (create) | worker | actor walk |
| `omp-kit site new <archetype> --out <dir>` | content (create) | worker | actor walk |
| `omp-kit site render <content.json> <out.html>` | page (create) | worker | actor walk |
| `omp-kit site check [--browser] <page>` | verdict (check) | worker, verifier | failure modes |
| `omp-kit site score --reference <json…> <page>` | score (measure) | verifier | actor walk |
| `omp-kit site selftest` | planted negatives (explain) | verifier, CI | failure modes |
| `omp-kit site doctor` | spec + catalog integrity (health) | CI, worker | day-2 ladder |

Gaps to build: `catalog`, `visual show/retire`, `extract` as a verb (today it is a scripts/site driver), `new`, `score`, `doctor`.

Caption and caveat contract (row 3 of the loop, `caption` field of every item): the caption states
the measured claim and its source; the caveat lives in the caption or its immediately-following
note, never in a tooltip; length ceiling 30 words; banned constructions are an invented analogy, an
unattributed comparison, and a superlative without a measurement. `site check` refuses a caption
over the ceiling or one naming a comparison with no reference extract.

## 8. Ordered work (beads outline)

1. **Extractor per-visual record + coverage assertion** — extend `extract.mjs` to emit one record per content visual (class, box, primitives, text labels, role/aria, figure/caption, motion) and prove coverage against the DOM count. Ship as `site extract`.
2. **Reference inventory** — run the extractor on ≥ 6 reference sites, store the extracts with provenance, classify visuals into classes, and **publish the median table** that every score axis is measured against (this is the artifact "as high as Jeffrey" is checked with; without it the claim is unfalsifiable).
3. **Gap matrix** — our current pages (BTP and companions) vs the classes; each gap names the class and the page that needs it.
4. **Spec v2 schema** — a visual item contract: id, class, tier, data schema, rest state, motion contract (naming the consequence it reveals), a11y equivalent, caption contract, density floor, refusals, planted negative. `validate.mjs` refuses an incomplete item and a tier whose items sit under the density floor.
5. **Build the five missing classes** — live canvas exhibit, diagram set, plate, image card, and the promoted evidence set — to the tiered catalogue, each with a planted negative. Diagram items must first clear the density floor: a diagram under 15 primitives is refused as a thin item, not shipped as a category placeholder.
6. **Template process** — `site new <archetype>` scaffolds content naming catalog ids; each archetype declares required visual classes **and its absent-visual fallback**; `site check` enforces both, and a section may declare `visual: none` with a reason (NP-13).
7. **Ranking instrument** — `site score` with the two axis families above (absolute floors, composition against the published median table); a planted negative proves it reports an ad-hoc figure as `not_in_catalog`, a missing equivalent as `no_equivalent`, a filler visual as `filler_visual`, and a thin diagram as `under_density`.
8. **Rebuild BTP through the library** — no ad-hoc SVG; replace the three raster share cards; `site score` ≥ median on every axis; 3 non-author passes on the exact bytes.
9. **Ten cold-start sites by ten agents** — harness clock; the chief tick reports the eight metrics; a finding reopens the spec.

## 9. Out of scope

- No stored golden PNGs: the browser tier measures five live viewports in a real browser; there is no committed screenshot artifact class today (J-2026-12-17-03 has nothing to register). If goldens are added later they get an owner, byte ceiling, retention and census coverage first.
- No new dependency for image generation; the visuals are SVG/Canvas produced by the generator.
- No change to the release path or the spec-v1 instruments' contracts (additions only; v2 is additive).
