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

- `omp-kit site catalog --json` lists ≥ 24 visuals across ≥ 5 classes: the 8 instruments plus the four missing classes (live canvas exhibit, diagram set, plate, image card), each with id, class, data schema, rest state, motion contract, a11y equivalent, caption contract, refusal codes and planted negative.
- `omp-kit site new <archetype>` writes a passing `content.json` for every one of the 8 archetypes.
- `omp-kit site check` refuses a page whose figure is not a catalog id (`R34_VISUAL_NOT_IN_CATALOG`), and `site selftest` proves it with a planted negative.
- `omp-kit site score` compares one built page with ≥ 6 reference extracts and prints one row per axis: rest state, data contract, a11y equivalent, motion/reduced-motion, byte weight, caption/caveat, coverage assertion.
- A reference page built through the pipeline scores **≥ the reference median on every axis**, confirmed by 3 non-author passes on the same bytes.
- Shipped in a cut and exercised from the installed binary (`site catalog`, `site new`, `site check`, `site score`, `site selftest`).

### Level 2 — process (steady state, over the next ten sites built by ten different agents)

| metric | target | why this number |
|---|---|---|
| `decisions_open` | 0 | the renderer never had to guess |
| `hand_fixes_per_site` | 0 | nobody edited output; the generator was correct |
| `decision_findings_per_site` | 0 | review found content problems only |
| `first_pass_yield` | ≥ 90 % | green on the first build |
| `time_to_first_green` | < 10 min (harness clock) | cheap enough that agents actually use it |
| `catalog_coverage` | 100 % of visuals on the page are catalog ids | no ad-hoc art |
| `score_vs_reference` | ≥ 1.0 median on every axis | parity or better, measured |
| `unreviewed_visuals` | 0 | every visual in a created page had a non-author verdict |

**Vanity metrics explicitly forbidden in gates:** commit count, catalog size as a success proxy, animation count, "looks good" self-report, an unreviewed cohort.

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
| NP-9 | Motion as atmosphere — a loop with no consequence | "more motion = liveness" was the failure that produced the previous waves of review | a live visual must show a state change or answer a question; a pure loop is refused |
| NP-10 | Self-reported score / comparison without a reference extract | the 10-minute bar passed on an agent's own word | score reads a harness measurement and a stored extract only |
| NP-11 | Hand-edited output | the generator was wrong and nobody fixed it | the rendered file is never edited by hand; a hand edit is a generator bug and files a bead |
| NP-12 | Unreviewed candidate cohort | a page without a non-author pass cannot close | review receipt bound to the exact digest |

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

## 8. Ordered work (beads outline)

1. **Extractor per-visual record + coverage assertion** — extend `extract.mjs` to emit one record per content visual (class, box, primitives, text labels, role/aria, figure/caption, motion) and prove coverage against the DOM count. Ship as `site extract`.
2. **Reference inventory** — run the extractor on ≥ 6 reference sites, store the extracts with provenance, classify visuals into classes.
3. **Gap matrix** — our current pages (BTP and companions) vs the classes; each gap names the class and the page that needs it.
4. **Spec v2 schema** — a visual item contract: id, class, data schema, rest state, motion contract, a11y equivalent, caption contract, refusals, planted negative. `validate.mjs` refuses an incomplete item.
5. **Build the four missing classes** — live canvas exhibit, diagram set, plate, image card — one item each to start, each with a planted negative. Then extend instruments where the gap matrix demands.
6. **Template process** — `site new <archetype>` scaffolds content naming catalog ids; each archetype declares required visual classes; `site check` enforces it.
7. **Ranking instrument** — `site score` with the axes and thresholds above; a planted negative proves it reports an ad-hoc figure as `not_in_catalog` and a missing equivalent as `no_equivalent`.
8. **Rebuild BTP through the library** — no ad-hoc SVG; replace the three raster share cards; `site score` ≥ median on every axis; 3 non-author passes on the exact bytes.
9. **Ten cold-start sites by ten agents** — harness clock; the chief tick reports the eight metrics; a finding reopens the spec.

## 9. Out of scope

- No stored golden PNGs: the browser tier measures five live viewports in a real browser; there is no committed screenshot artifact class today (J-2026-12-17-03 has nothing to register). If goldens are added later they get an owner, byte ceiling, retention and census coverage first.
- No new dependency for image generation; the visuals are SVG/Canvas produced by the generator.
- No change to the release path or the spec-v1 instruments' contracts (additions only; v2 is additive).
