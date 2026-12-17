# Material objections

Each objection cites the plan line and, where relevant, the code it describes. Severities: **Blocker** = the plan's acceptance can pass while the stated mission fails; **Major** = will cause rework or a bypass; **Minor** = clarity or completeness.

## (a) Catalogue-as-contract vs the 12 negative patterns

1. **Blocker — NP-2 is under-scoped and one existing code path injects raw SVG.** The plan says `site check` "refuses a page whose figure is not a catalog id (`R34_VISUAL_NOT_IN_CATALOG`)" (§5). The code it extends proves only figures carrying `data-instrument`: `scripts/site/check.mjs:169` regexes `<figure[^>]*data-instrument="[a-z_]+"...`, and the renderer's gallery pastes content SVG verbatim: `scripts/site/render.mjs:149` — `<figure><div class="fig-body">${f.svg || ''}</div>...`. A hand-authored `<svg>` pasted into a `claim`/`gallery` figure without `data-instrument`, or inline in any section, is matched by no check. R34 must be a DOM-level rule over *every* `<svg>`, `<canvas>`, `<img>` in output: each must sit inside a renderer-emitted `data-visual="<id>@<version>"` root whose subtree equals the renderer's output for that item's data. Content must reject raw `svg`/`html` keys outright (new code, e.g. `R35_RAW_MARKUP_IN_CONTENT`).

2. **Blocker — NP-11 has no gate at all.** The plan only asserts a norm: "the rendered file is never edited by hand; a hand edit is a generator bug and files a bead." Nothing detects a hand edit. Any hand-edited HTML that keeps the markup shape passes `check.mjs` today — that is exactly how the `.handmade{color:#123456}` page passed 24/24 (R33's own history in `refusals.json`). Minimum viable gate: renderer embeds `<meta name="content-digest" content="sha256(canonical content.json)">` and `<meta name="renderer-version">`; `site check --content content.json` re-renders in memory and refuses byte mismatch (`R36_OUTPUT_DRIFTED`). Without `--content`, provenance is `UNVERIFIED` and the page cannot close. Also verify each visual subtree by re-rendering `renderVisual(id, data, version)` and comparing normalized outerHTML — a valid `data-visual` attribute on hand-written markup is otherwise a free lie.

3. **Blocker — NP-4's "require a table/list equivalent" accepts any `<table>`/`<pre>`.** `scripts/site/check.mjs:168-172` already passes on the mere presence of `/inst-fallback|<pre|<table|<ol/` inside the figure. An empty `<pre></pre>`, "see chart", or unrelated table passes. The equivalent must be *generated from the same data by the catalogue renderer* and the check must prove data equivalence: e.g. for a chart, fallback row count equals data-series length and each row carries label+value tokens from the content data; for a canvas exhibit, the equivalent list encodes the same states/outputs the exhibit can reach. It also must not be `aria-hidden` or `display:none`-removed from the accessibility tree.

4. **Major — NP-1 ("refuse an `<img>` whose pixels contain readable text") is not implementable as an HTML check.** The plan forbids new image-generation dependencies (§9) and the checker inspects markup, not pixels. Either (i) raster admission happens once at catalogue-registration time with a recorded `contains_text: false` attestation (OCR or vision check, its tool and version recorded in the item), and the page check refuses any `<img>` not emitted by a registered image-card item, or (ii) all agent-authored images are refused and image cards only accept pre-admitted assets. Also close the SVG escape hatch: an `<svg>` embedding a raster via `<image href="data:image/png...">` never produces an `<img>` element; `extract.mjs` already tracks `svg.with_image`, so the check must too (catalogue SVG output may contain no raster `<image>` unless the item declares it and carries the same attestation).

5. **Major — NP-3 conflates "rest state" with "static output".** Any inline SVG is trivially "drawn without JS". The real properties are: a named rest state exists in the contract, it equals the final state, it is non-empty, and it is what a no-JS and reduced-motion reader sees. That needs a browser-tier check: load with JS disabled, assert the visual root has non-zero rendered box and primitive/content count ≥ contract minimum, and under `prefers-reduced-motion: reduce` assert the rendered state equals the no-JS rest state (or the declared rest frame). The blanket CSS in `render.mjs:241` (`animation-duration:.001ms!important`) cannot stop a canvas rAF loop and does not even satisfy the existing R17 probe, which requires an `animation-name:none` rule (`scripts/site/tierb.mjs:62-67`). Note that mismatch is live today: a good page fails R17 as written, and the renderer's rule is the wrong shape.

6. **Major — NP-5 needs a decorative/informative split, and the plan cites an anti-example approvingly.** §3.1 notes asupersync's seven diagrams are "all `aria-hidden`" without marking that as a problem. A *decorative* graphic gets `aria-hidden="true"`; an *informative* diagram (carries data, has a caption that says something) must NOT be `aria-hidden`; it needs an accessible name plus its table/list equivalent. Every catalogue item declares `role: decorative | informative`; the check refuses informative items with `aria-hidden` (NP-4/5) and decorative items exposed without a name or role. A pure "aria-hidden/role check" as written can be satisfied by slapping `aria-hidden` on everything — the exact failure of the reference site.

7. **Major — NP-6 is not mechanically checkable as written.** "Refuse trivial encoding; require log/ratio/delta encoding" cannot be derived from markup, and it over-prescribes: honest linear bars on close values are fine; the defect is a graphic whose shape carries no information beyond the number. Make it a data-contract rule: each item's schema requires a `why_graphic` declaration naming the comparison the shape shows (e.g. "ratio", "distribution", "sequence"), and `compare_bars`/`xy_plot` contracts refuse when the declared encoding is vacuous: for linear scale, `max/min < 2` (or all deltas within a declared noise band) refuses `R37_TRIVIAL_ENCODING`; otherwise the content must use a table. Planted negative: two series 100 vs 104. The threshold belongs in the spec, not "log/ratio/delta".

8. **Major — NP-8 "duplicate-representation refusal" has no identity key.** Detecting "the same data drawn twice on one page" from markup requires a source identity. Every visual instance must carry `data-source` = content JSON pointer (or canonical sha256 of its data object); check refuses two visual roots with the same data digest unless one declares `role: inset|legend` referencing the primary. Otherwise hero instrument + later instrument_section repeating the same series passes.

9. **Major — NP-9 ("motion as atmosphere") needs a mechanical rule.** Add: CSS animations with `animation-iteration-count: infinite` and JS visuals that keep mutating after rest are refused (`R38_PURE_LOOP`) unless the item's motion contract declares a consequence event (what state changes, what question it answers) AND a browser-tier test observes a state delta at the declared interval. Note the tension with scoring: frankentui's extract contains `ping`/`pulse` infinite CSS animations (`var/agent-tmp/jeff-extract/ft.json` motion array), so the motion axis must measure the contract (rest state, reduced motion, consequence) — not raw animation count — or it will reward the exact atmosphere NP-9 bans.

10. **Major — NP-10 "stored extract only" still trusts caller-supplied files.** `site score --reference <extract.json…>` can be pointed at an agent-authored, weak extract. Reference extracts must be registered in a pinned reference set with provenance: `url`, `fetched_at`, extractor version, viewport, `sha256`, coverage checks true. Score refuses unregistered extracts unless an explicit `--unpinned` flag prints `UNVERIFIED` and exits nonzero for gate use. Score must also run the extractor on the page under test itself (same extractor version, same viewports) rather than accepting a page-provided JSON metrics blob.

## (b) "≥ reference median on every axis" is not measurable or falsifiable as written

11. **Blocker — four of seven axes have no reference analogue, so the median is vacuous.** The reference extracts (Jeffrey Emanuel sites) contain no catalogue ids, no data contracts, no planted negatives, no rest-state declarations. If score instruments the reference pages for "data contract" / "rest state" / "a11y equivalent" / "caption/caveat", they score 0 or "absent"; the median is 0 and any catalogue page that emits the attribute passes. Split the axes explicitly:
    - **Reference-comparable measured axes** (same extractor on both sides): visual coverage of content sections; visual density per 1000 words / per viewport; raster image count; inline SVG primitive count and per-visual primitive count; visuals with live text labels vs none; bytes per visual; visuals with labels/captions present; motion present at rest vs animated. These get numeric units and a direction (`≥` or `≤`).
    - **Contract axes** (absolute, no median): rest state proven without JS; a11y equivalent generated from same data; caption with caveat; reduced-motion equality; planted negative executable; catalogue id + version present. Pass/fail at 100%, never compared to a median of references that do not implement them.

12. **Blocker — the reference set as chosen makes parity trivial or undefined.** `var/agent-tmp/jeff-extract/` holds six extracts, one of which is `ftlab.json` (`frankentui.com/how-it-was-built/spec-evolution-lab#c=...`), not a homepage, and `cp.json` (`classic-patents.com`) has "nothing ≥ 200×120 in the opening viewport" (§3.1) — zero content visuals. A median over six numbers where one is 0 drags thresholds to zero. Define the reference set as a frozen, named list with inclusion/exclusion criteria (homepages only, at least one content visual), pin their digests in the spec, and compute/page median at scoring time from the pinned files with their hashes printed.

13. **Blocker — viewport mismatch makes the existing extracts non-comparable.** §3.1 measured references at **1365×768**; `scripts/site/tierb.mjs:7-13` measures pages at 1440×900, 768×900, 390×844, plus two 200%-zoom phone cases. If score extracts the built page at the tier-B viewports and compares to 1365×768 references, box sizes, fold composition and density numbers are apples-to-oranges. Define one scoring viewport set (reference captures and page capture identical) and record viewport in the extract + provenance; re-capture references at that set.

14. **Major — "byte weight" is undefined and not measurable from the current extractor.** `extract.mjs` reports `network.transfer_bytes` from resource timing, which excludes the HTML document itself (the main object) and is cache/compression dependent; a locally rendered `file://` page has no transfer entries at all. Define the axis: gzip/brotli size of the complete page document plus inlined asset bytes, measured locally and deterministically, or drop it from "reference median" and make it an absolute ceiling (e.g. ≤ 500 KB uncompressed; the references are JS-heavy static sites and their transfer bytes include framework bundles irrelevant to our generated page — comparing our single HTML to their Next.js transfer total is meaningless in both directions).

15. **Major — "confirmed by 3 non-author passes on the same bytes" tests determinism, not validity.** Three reviewers reading the same score output can agree on a wrong number. Falsifiability requires: `site score` prints one machine-readable row per axis `{axis, direction, page_value, reference_median, threshold, verdict}`, exits nonzero on any below-threshold axis, and has a planted negative *per axis* proving a degraded page drops below the gate (currently only two negatives are named: `not_in_catalog`, `no_equivalent`). The "every axis" conjunction also needs a stated tolerance rule (e.g. tie counts as pass; continuous axes pass at ≥ 0.9× median only if declared in spec — otherwise exact medians over n=6 are brittle).

16. **Major — circular acceptance sentence.** "A reference page built through the pipeline scores ≥ the reference median on every axis" — the reference page is not built through our pipeline; presumably "a page built through the pipeline (starting with BTP)". Rewrite the acceptance in terms of concrete commands, inputs and exit codes on the BTP rebuild.

17. **Major — the count "≥ 24 visuals across ≥ 5 classes" is ungrounded.** 8 instruments + 4 missing classes = 12 items across 5 classes (instruments class + 4). The other 12 items are never enumerated, named, or justified by the gap matrix (§8 step 3), so the checklist can be met by padding trivial items — a vanity metric the plan itself forbids. Either define the count as derived from the gap matrix (and list which classes need how many items with what coverage), or state the real bar: every class required by the archetype→class map is represented, and every gap-matrix row is closed.

## (c) The four missing classes are named, not specified

18. **Blocker — no class in §5 has a data schema, rest state, motion contract, equivalent, caption, refusal, planted negative, or size.** The 8 v1 instruments each carry all of these in `instruments.json` and are cross-checked by `validate.mjs`; "one item each to start" for the four new classes specifies none of it, so "build the four missing classes" is not buildable without re-opening plan space. Specifically:
    - **live canvas exhibit**: the v1 shared contract says "a `<canvas>` layer only when the object animates" and `<svg>` shell is rest. Specify: rest state is the static SVG/DOM frame (canvas is absent at rest); data schema drives both frames; JS budget; interaction contract (click/keyboard step or pause); pauses offscreen and on hidden tab; `matchMedia(prefers-reduced-motion)` branches to static; accessible equivalent is a table/list of the states/outputs; `R16`/`R17` browser checks; planted negatives (canvas-only, unguarded rAF, no keyboard path). Also specify how many and which exhibits (the reference has hero canvas + three figure canvases on frankenchemistry; at least one exhibit item is not enough for the hero+figure patterns).
    - **diagram set**: "set" is ambiguous (multiple diagrams in one section? a diagram collection class?). Specify diagram kinds and a graph schema (nodes/edges/kinds/labels/status), layout constraints (deterministic layout, no force simulation at build time), text-as-live-SVG rules (no baked raster), `aria-hidden` policy for decorative vs informative, fallback as nested list/table, min sizes, planted negative (unlabelled node, missing edge label, empty diagram).
    - **plate**: undefined beyond "large labelled artwork". Specify what data a plate takes (labelled illustration is data-bearing: labels + callouts + coordinates?), whether it may contain raster, tokens-only colours, caption caveat, and how it differs from a diagram and from an image card.
    - **image card**: where images come from given "no new dependency for image generation" and R09 refusing remote assets (local committed asset with licence/credit, dimensions, alt text, caption, text-free attestation per NP-1, no upscaling, aspect box, lazy loading, duplicate-source rule). Specify whether image cards are usable in hero/first fold (R08 says no) and in which archetype.
    - Also define **class taxonomy** upfront: the plan classifies reference visuals into classes in §8 step 2, but the class list ("live canvas exhibit, diagrams, plates, image cards, and the data instruments") is asserted in §3.1 — classification criteria (box threshold, role, motion, content) must live in spec v2, not be improvised during extraction.

19. **Major — "versioned library item" is declared in §1 but never defined.** No item version scheme, no pinning in content (`id@version` vs resolving latest), no policy for breaking item changes, no `deprecated` vs `removed` state, no renderer-version reproducibility. Content that names `compare_bars` will silently change appearance when the item is edited; "a versioned, data-contracted catalogue item" requires content to pin `{id, version}` and check to resolve that exact version (or refuse `Rxx_VISUAL_VERSION_UNKNOWN`). Retire needs `deprecated` (still renders for pinned content) vs `removed` (refuses) with `replaced_by`.

20. **Major — migration of the 8 v1 instruments into the v2 catalogue is not planned.** §9 says "No change to ... the spec-v1 instruments' contracts (additions only; v2 is additive)", but Level 1 needs `site catalog` to list "the 8 instruments plus the four missing classes" with `id, class, data schema, rest state, motion contract, a11y equivalent, caption contract, refusal codes and planted negative`. Today `instruments.json` has `purpose, data, rest, motion, a11y, size` — no class, no caption contract, no refusal list, no planted negative — and the 8 existing instruments have no planted negatives in `check-negatives.mjs` (they only mutate generic codes). Re-versioning them as v2 catalogue entries with per-item planted negatives without changing their rendering contracts is a concrete workstream that must be in §8 before `site new` can name them.

## (d) Verbs table (§7) is incomplete

21. **Major — missing nouns × lifecycle verbs:**
    - **visual item create/version** (the authoring lifecycle): `visual add` / `visual update` / `visual deprecate` are absent; only `show` and `retire` exist. Without `add`/`update`, how does a worker ship a new item to the catalogue? A hand-edited `instruments.json`/`instruments.mjs` is the ad-hoc path the plan is trying to abolish.
    - **visual item verify/render**: `visual render <id> --data <json> [--out html]` and `visual verify <id>` (runs the item's executable planted negative, checks schema + min height + fallback) are missing. An item author has no actor walk that proves an item before it is wired into a page.
    - **catalogue discovery**: `catalog --json` list only; no `catalog --class` / `visual list --class` / `visual search` for the worker choosing an item.
    - **spec lifecycle**: `spec show` / `spec validate` / `spec bump` — currently `validate.mjs` exists only as a script; workers and CI need `site spec validate` and `site spec show --json`.
    - **reference extract store**: only `extract` (create) exists. Missing `reference list`, `reference show <id>`, `reference refresh <id>` (re-capture with new fetched_at/digest), `reference pin/register`, `reference prune`. A store with provenance and pinning needs its own read/refresh/pin verbs; otherwise nobody can audit or refresh the six baselines.
    - **review receipt (NP-12)**: no verb at all. Missing `site review record <page> --verdict pass|fail --reviewer <id> --digest <sha> --cue <string> --viewport ...` and `site review show` / receipt verification. Reviewer is an actor mentioned nowhere in §7: add `reviewer` (non-author) and `site maintainer` roles to the actor column.
    - **verdict/score provenance**: `score` output needs `site check --json` and `site score --json` contracts plus emission to a ledger; a `site report` / `site metrics` verb is required for Level 2's eight metrics (`hand_fixes_per_site`, `first_pass_yield`, `time_to_first_green`, `unreviewed_visuals` cannot be computed from nothing — every `new/check/score/review` run must emit a machine event, and `site report` aggregates them). Without this, the chief tick has no source.
    - **day-2 upgrade**: `site migrate <site>` / `site upgrade` to move content from spec v1 → v2 and from item version N → N+1, re-render and diff; `site doctor` checks integrity but does not migrate. Also `site diff <before.html> <after.html>` or `score --baseline` for day-2 comparison (a rebuild that fixes one axis and silently regresses another must be visible).
    - **failure-mode verbs**: `site check` on a fragment/page without content.json needs an explicit `--unverified` path; `site selftest --item <id>` (or `visual verify`) for per-item negatives; `site doctor --fix` for repair of stale generated catalog/index files (or explicitly refuse repair and only report — state which).
    - Also rename collision risk: `site extract` vs existing `extract.run.mjs`/`extract.mjs` drivers; specify the CLI wraps the same implementation and the scripts become thin aliases (or are deleted), not a second code path.

22. **Minor — §7 "Gaps to build" omits the new verbs implied by the plan itself:** `visual add/verify`, `spec validate`, `reference list/refresh`, `review`, `report`, `migrate` are not listed, so the bead outline in §8 will under-scope.

## (e) Ordering risks in §8

23. **Blocker — per-visual schema and extractor version must be fixed before the reference store is populated.** Step 1 ships the extractor and step 2 stores extracts with provenance; if the record schema is revised after step 2 (it will be — the plan has not defined visual root detection, box threshold, class fields, motion fields, or provenance fields yet), the stored references need re-extraction and any scores computed against them are unreproducible. Make step 1 = *define extractor record schema v2 + visual-root contract + provenance fields + golden fixture + version pin*, then step 2 runs and stores.

24. **Blocker — the archetype → required visual class mapping is never produced.** Step 6 ("each archetype declares required visual classes") depends on data from step 2 (which sections of reference sites contain which visual classes) and the class taxonomy. The gap matrix in step 3 only covers "our current pages vs the classes". Insert derivation of archetype↔class incidence from the reference extracts before the template step; otherwise `site new` invents requirements by opinion, violating the measured-basis discipline `grammar.json` already follows (`measured_basis` field).

25. **Blocker — review protocol and receipt have no step.** Level 1 and NP-12 require "3 non-author passes on the same bytes" and "review receipt bound to the exact digest", but §8 has no bead for the review schema/verb/digest binding. Step 8 (rebuild BTP) claims it will do 3 passes with no tool to record or verify them. Add an explicit step before step 8.

26. **Major — build gate changes (R34–R38, provenance digest, catalogue check, R17 fix) are not a step.** §8 goes from "spec v2 schema" (step 4) and "build four classes" (step 5) straight to template (6) and score (7), but never schedules the renderer/check changes that reject raw SVG, enforce provenance digest, fix the `prefers-reduced-motion` CSS vs tier-B mismatch (`render.mjs:241` vs `tierb.mjs:62-67`), or operate at DOM level rather than the `data-instrument` regexes (`check.mjs:169,191,214`). That work is the actual gate and must precede template and score.

27. **Major — step 7 (score) must precede step 8 (rebuild) — correct — but step 8 also depends on template step 6 and the review verb; and step 8 should be followed by a single integrator dogfood site before step 9's ten cold-start agents.** Running ten agents straight after the first rebuild multiplies any systemic harness defect 10× and contaminates `first_pass_yield` with a known-broken starting state. Add step 9a: one cold-start site by the integrator with the harness clock, fix harness defects, then open the cohort. Also metrics emission (`report`/event ledger) must exist before the cohort, not be improvised during it.

28. **Major — wrong parallelism:** step 5 "build the four missing classes" and step 6 "template process" look parallel in the outline but step 6's `site new` fixtures and archetype requirements need the item ids and schemas from step 5 (and the class taxonomy). They can only parallelize after the item contract + catalogue IDs exist. Conversely, the four classes can be built in parallel with each other once spec v2 + planted-negative harness (step 4) exists — say so explicitly. Extractor work and spec v2 class taxonomy also couple: taxonomy must be drafted with the extractor schema, not after step 2.

29. **Minor — step 8 rebuilds BTP "replace the three raster share cards"** — share cards (1280×720 with baked text, §3.2) are social meta images, outside the on-page visual catalogue; replacing them is a real task but belongs to a different spec surface (OG image generation), not the on-page visual library. Either scope it out or name the item/class that owns it; don't hide it in "rebuild BTP".

## (f) Anything that lets hand-edited or ad-hoc output pass

30. **Blocker — consolidated bypass list:**
    - Hand-written HTML with valid markup passes all of `check.mjs` today; NP-11 has no digest/re-render gate.
    - `gallery` content key `svg` is injected raw (`render.mjs:149`); R34 aimed only at figures misses it.
    - `data-visual="<valid-id>"` can be spoofed on arbitrary markup unless check re-renders the item from its data and compares the subtree.
    - Content can still add unknown keys that the renderer ignores or passes through (e.g. any future `html`, `svg`, `raw` field); content schema must be closed (`additionalProperties: false`) with a refusal for raw markup.
    - R16's fallback regex accepts any `<pre>/<table>/<ol>`; equality with data is not checked.
    - `score --reference` accepts arbitrary unregistered extract files; a weak reference makes median trivial.
    - Reference extracts themselves have no digest/provenance fields in `extract.mjs` output today (`out.url, title, viewport, coverage` only — no fetched_at, no extractor version, no sha, no viewport list) and could be hand-edited.
    - `site selftest` proves codes against one fixture page; per-item planted negatives can be prose strings in the spec rather than executable fixtures unless the item contract requires a runnable negative (mutation of content/data that `visual verify`/`selftest` executes).
    - The renderer's blanket reduced-motion rule is a fake pass for canvas rAF and doesn't even satisfy tier-B R17's `animation-name:none` probe; a canvas page could ship and fail only under a browser test that doesn't exist.
    - Extract coverage asserts element count only (`coverage.elements_recorded === elements_total`); a visual could be omitted from the per-visual record unless coverage also counts visual roots (`visual_roots_recorded === visual_roots_total`) and the inventory lists every visual with a selector-based definition.

---

# Diff-style revisions

### R1 — Section 1/4/5: item versioning and output provenance (fixes objections 19, 2, 30)

```diff
-Every visual on a ZestStream page — a diagram, a chart, a plate, a live canvas exhibit, an image card — is a **versioned library item** from one catalog. The generator renders it from data with a contract: a rest state that draws without JS, motion that is opt-in and respects reduced motion, an accessible table or list equivalent, a caption that carries the caveat, a planted negative, and a refusal code when a page tries to use art that is not in the library.
+Every visual on a ZestStream page — a diagram, a chart, a plate, a live canvas exhibit, an image card — is a **versioned library item** from one catalog. Content pins it as `{id, version}` (e.g. `compare_bars@2`); the catalog resolves that exact version, and a version is immutable once referenced by shipped content (a change is a new version; retire is `deprecated` for pinned readers, `removed` only after no pinned page references it, with `replaced_by`). The generator renders it from data with a contract: a rest state that draws without JS, motion that is opt-in and respects reduced motion, an accessible table or list equivalent generated from the same data, a caption that carries the caveat, a declaimed `what_it_shows` (for charts: the comparison the shape carries), an executable planted negative, and a refusal code when a page tries to use art that is not in the library. The renderer embeds `<meta name="content-digest">`, `<meta name="renderer-version">` and per-visual `data-visual="id@version"` + `data-source="<content pointer>"`; a hand edit is detectable because the output no longer matches a re-render of its content.
```

### R2 — Section 3.2: record the two code bugs the plan must fix, not just the gallery slot

```diff
-| figures | `render.mjs:149` emits `f.svg` raw from `content.json`, caption only | **no contract, no id, no catalog, no data schema, no a11y equivalent, no refusal** — an ad-hoc SVG bypasses every check |
+| figures | `render.mjs:149` emits `f.svg` raw from `content.json`, caption only; `check.mjs` inspects only `<figure data-instrument>` and no canvas/visual provenance exists | **no contract, no id, no catalog, no data schema, no a11y equivalent, no refusal** — an ad-hoc SVG outside an instrument figure bypasses every check; the raw `svg` slot must be removed and content schema closed |
+| motion / reduced motion | `render.mjs:241` emits a blanket `animation-duration:.001ms!important` rule; it cannot stop canvas rAF loops and does not satisfy tier-B `R17`'s `animation-name:none` probe (`tierb.mjs:58-66`) | a canvas item can ship with unguarded rAF and no rest-frame equality check; R17 must be re-based on render-state equality under `emulateMedia({reducedMotion:"reduce"})` + JS disabled |
```

### R3 — Section 5 Level 1: make the acceptance measurable, fix the count, add provenance/version gates

```diff
-- `omp-kit site catalog --json` lists ≥ 24 visuals across ≥ 5 classes: the 8 instruments plus the four missing classes (live canvas exhibit, diagram set, plate, image card), each with id, class, data schema, rest state, motion contract, a11y equivalent, caption contract, refusal codes and planted negative.
+- `omp-kit site catalog --json` lists every class with at least the number of items the gap matrix requires (not an arbitrary 24): the 8 v1 instruments re-admitted as v2 catalogue items (same rendering contracts; class `instrument`) plus the four missing classes (live canvas exhibit, diagram set, plate, image card) with explicit item list and counts derived from the gap matrix. Each item carries id, version, class, data schema, rest state, motion contract (including `consequence` for any loop), a11y equivalent contract, caption contract, `role: decorative|informative`, refusal codes, min size, and an **executable** planted negative that `site visual verify <id>` runs and `site selftest` includes.
-- `omp-kit site new <archetype>` writes a passing `content.json` for every one of the 8 archetypes.
+- `omp-kit site new <archetype>` writes a passing `content.json` for every one of the 8 archetypes; each archetype declares the visual classes it requires, derived from reference extract section incidence (measured, recorded in the spec like `grammar.json`'s `measured_basis`).
-- `omp-kit site check` refuses a page whose figure is not a catalog id (`R34_VISUAL_NOT_IN_CATALOG`), and `site selftest` proves it with a planted negative.
+- `omp-kit site check --content <content.json> <page.html>` (a) re-renders content and refuses byte drift (`R36_OUTPUT_DRIFTED`); (b) walks every `<svg>/<canvas>/<img>` in output and refuses any not inside a `data-visual="id@version"` root with matching `data-source` (`R34_VISUAL_NOT_IN_CATALOG`, `R34b_VISUAL_VERSION_UNKNOWN`); (c) re-renders each visual root from its data and refuses subtree mismatch (`R36b_VISUAL_SUBTREE_DRIFTED`); (d) refuses raw `svg`/`html` keys in content (`R35_RAW_MARKUP_IN_CONTENT`); (e) proves fallback equivalence by data (row/point/state counts match) not tag presence; (f) runs tier-B no-JS rest-state and reduced-motion render-equality checks for catalogue items. Without `--content`, provenance is `UNVERIFIED` and gate exit is nonzero.
-- `omp-kit site score` compares one built page with ≥ 6 reference extracts and prints one row per axis: rest state, data contract, a11y equivalent, motion/reduced-motion, byte weight, caption/caveat, coverage assertion.
+- `omp-kit site score --reference-set <registered-id> <page>` extracts the page with the same pinned extractor and the same viewport set used to capture the pinned references (reference extracts carry url, fetched_at, extractor version, viewport, sha256, coverage checks; unregistered extracts require `--unpinned` and produce an UNVERIFIED nonzero exit). It prints one JSON row per axis with `{axis, family, direction, page_value, reference_median, threshold, verdict}`: **reference-comparable axes** (visual coverage of content sections, visual density per 1000 words, raster count, primitives/visual, live-text labels/visual, document bytes gzipped) compared to the median of the pinned reference set; **contract axes** (rest-state proven, data contract, a11y equivalent, caption/caveat, reduced-motion, catalogue id+version) absolute 100% pass/fail. It exits nonzero on any failing axis. A planted negative per axis proves each axis can fail.
-- A reference page built through the pipeline scores **≥ the reference median on every axis**, confirmed by 3 non-author passes on the same bytes.
+- A page built through the pipeline (starting with BTP; references are measurement inputs, not built pages) scores pass on every contract axis and ≥ the pinned reference median (or ≤ for lower-is-better) on every reference-comparable axis, with the score JSON, page digest, content digest and reference set sha printed; 3 non-author review receipts, each bound to the same page digest via `site review record`, are present and verified.
```

### R4 — Section 5 Level 2: give the metrics emit sources

```diff
-| `hand_fixes_per_site` | 0 | nobody edited output; the generator was correct |
+| `hand_fixes_per_site` | 0 | nobody edited output; the generator was correct; measured as `R36` drift refusals + edits to rendered HTML between render and check (events emitted by `site render/check`) |
@@
-| `first_pass_yield` | ≥ 90 % | green on the first build |
-| `time_to_first_green` | < 10 min (harness clock) | cheap enough that agents actually use it |
+| `first_pass_yield` | ≥ 90 % | green on the first build — each `site check --content` run emits `{site, attempt, verdict, failed_codes, elapsed_s}` to the harness ledger |
+| `time_to_first_green` | < 10 min (harness clock) | cheap enough that agents actually use it — measured from `site new` to first green `check` event in the same ledger |
@@
-| `unreviewed_visuals` | 0 | every visual in a created page had a non-author verdict |
+| `unreviewed_visuals` | 0 | every visual in a created page had a non-author verdict; `site review show --digest` joins against `check` visual roots and counts unmatched ones |
```

### R5 — Section 6: rewrite the negative-pattern table with enforceable gates

Replace rows NP-1–NP-12 with:

```diff
-| NP-1 | Image of text; labels baked into a raster (F6-01) | unreadable at display scale, cannot reflow or translate, fails WCAG 1.4.5 | refuse an `<img>`/raster whose pixels contain readable text; text must be live |
-| NP-2 | Ad-hoc pasted SVG in content | bypasses contract, a11y, planted negative; cannot be ranked | `R34_VISUAL_NOT_IN_CATALOG` |
-| NP-3 | Figure with no data contract or rest state | the object cannot render without JS; no defined failure | `R16`-class refusal |
-| NP-4 | Graphic with no accessible equivalent | screen-reader user gets a run-on sentence or nothing (F7-02) | require a table/list equivalent with the figure |
-| NP-5 | Decorative graphic exposed to assistive tech | unnamed graphic (F6-02) | `aria-hidden`/role check |
-| NP-6 | Chart that adds nothing over the numbers (linear 13× bar pair) | the shape says "one big bar, one invisible bar" (F7-04) | refuse trivial encoding; require log/ratio/delta encoding |
-| NP-7 | Motion that hides the rest state, or ignores reduced motion | no-JS and reduced-motion readers land on a broken frame | rest-state + `prefers-reduced-motion` check |
-| NP-8 | The same data drawn twice on one page | redundancy that costs bytes and attention (F9-01) | duplicate-representation refusal |
-| NP-9 | Motion as atmosphere — a loop with no consequence | "more motion = liveness" was the failure that produced the previous waves of review | a live visual must show a state change or answer a question; a pure loop is refused |
-| NP-10 | Self-reported score / comparison without a reference extract | the 10-minute bar passed on an agent's own word | score reads a harness measurement and a stored extract only |
-| NP-11 | Hand-edited output | the generator was wrong and nobody fixed it | the rendered file is never edited by hand; a hand edit is a generator bug and files a bead |
-| NP-12 | Unreviewed candidate cohort | a page without a non-author pass cannot close | review receipt bound to the exact digest |
+| NP-1 | Image of text; labels baked into a raster (F6-01) | unreadable at display scale, cannot reflow or translate, fails WCAG 1.4.5 | rasters enter only through an admitted image-card item whose catalog entry records `contains_text:false` with the attestation tool+version; `check` refuses any `<img>` or SVG `<image>` not emitted by that item (`R39_RASTER_NOT_ADMITTED`) |
+| NP-2 | Ad-hoc pasted SVG/canvas/img in content or output | bypasses contract, a11y, planted negative; cannot be ranked | content schema closed (`R35_RAW_MARKUP_IN_CONTENT`); output check walks every visual root (`R34_VISUAL_NOT_IN_CATALOG`), verifies id@version, re-renders each item and compares subtree (`R36b_VISUAL_SUBTREE_DRIFTED`) |
+| NP-3 | Figure with no data contract or rest state | the object cannot render without JS; no defined failure | schema + tier-B no-JS check: visual root box non-empty, primitives ≥ item minimum, rest frame equals declared rest state (`R16_INSTRUMENT_NO_REST_STATE`) |
+| NP-4 | Graphic with no accessible equivalent | screen-reader user gets a run-on sentence or nothing (F7-02) | fallback generated by the item renderer from the same data; check proves row/point/state count matches data (`R40_EQUIVALENT_MISMATCH`) and fallback not hidden from AT |
+| NP-5 | Decorative graphic exposed to AT, or informative graphic hidden from AT | unnamed graphic (F6-02) or AT user loses data | item declares `role`; decorative ⇒ `aria-hidden="true"`; informative ⇒ accessible name + equivalent required and `aria-hidden` refused (`R41_ROLE_ARIA_MISMATCH`) |
+| NP-6 | Chart that adds nothing over the numbers (linear 13× bar pair) | the shape says "one big bar, one invisible bar" (F7-04) | item declares `what_it_shows`; linear-scale contract refuses when `max/min < 2` or spread within declared noise band unless encoding is declared `ratio|delta|log` (`R37_TRIVIAL_ENCODING`); planted negative: series 100 vs 104 |
+| NP-7 | Motion that hides the rest state, or ignores reduced motion | no-JS and reduced-motion readers land on a broken frame | per-item motion contract; tier-B renders no-JS and `reducedMotion:"reduce"` and asserts same state as rest; canvas items must branch on `matchMedia` and pause offscreen/hidden-tab (blanket CSS is not proof) (`R17_NO_REDUCED_MOTION`) |
+| NP-8 | The same data drawn twice on one page | redundancy that costs bytes and attention (F9-01) | each visual root carries `data-source`; check refuses duplicate source digests on one page unless one is declared `inset|legend` of another (`R42_DUPLICATE_VISUAL_DATA`) |
+| NP-9 | Motion as atmosphere — a loop with no consequence | "more motion = liveness" was the failure that produced the previous waves of review | infinite CSS/JS loops refused unless item contract declares the consequence event and tier-B observes the state delta at the declared interval (`R38_PURE_LOOP`) |
+| NP-10 | Self-reported score / comparison without a pinned reference extract | the 10-minute bar passed on an agent's own word | `score` accepts only registered reference sets (url, fetched_at, extractor version, viewport, sha256, coverage true); extracts the page itself; prints inputs + digests; planted negative per axis; unregistered input = UNVERIFIED nonzero |
+| NP-11 | Hand-edited output | the generator was wrong and nobody fixed it | `render` embeds content-digest + renderer-version; `check --content` re-renders and refuses byte drift (`R36_OUTPUT_DRIFTED`); no `--content` ⇒ UNVERIFIED; a drift files a bead |
+| NP-12 | Unreviewed candidate cohort | a page without a non-author pass cannot close | `site review record` writes a receipt `{page_sha256, content_sha256, reviewer, author, verdict, cues, viewports, date}`; `reviewer != author`; `site review show --digest` verifies count ≥1 (3 for Level 1) on exact bytes (`R43_REVIEW_RECEIPT_MISSING_OR_STALE`) |
```

### R6 — New section 6.1: specify the four classes enough to build

```diff
+| class | item(s) to start | data schema (shape) | rest state | motion / JS | a11y equivalent | caption | planted negative |
+|---|---|---|---|---|---|---|---|
+| live_canvas_exhibit | 1 hero exhibit + 1 figure exhibit | `{frames:[{state,label,values…}], question, controls:[{id,label}]}` (exact fields per item schema) | static inline SVG final frame; `<canvas>` absent or hidden until motion opt-in | rAF only while visible and not reduced-motion; keyboard step/pause; pause on `visibilitychange`; JS budget ≤ item ceiling | ordered list of states with the values each shows; same data source as canvas | required, states caveat/model limits | canvas replaces rest SVG; rAF ignores reduced motion; no keyboard path |
+| diagram_set | 1 section of linked diagrams (e.g. flow + detail) | `{kind, nodes:[{id,label,state}], edges:[{from,to,label}], flow:[ids]}` | deterministic static SVG layout (no force layout at build) | opt-in edge reveal once; reduced motion shows all | nested list of nodes and labelled edges | required | unlabelled edge; empty nodes; one node only |
+| plate | 1 labelled artwork plate | `{labels:[{id,text,x,y}], subject, callouts:[{ids,text}]}` | static inline SVG; tokens-only colours; no raster `<image>` | none or one-time callout reveal | list of labels and callout meanings | required caveat | baked text in raster; label overlaps; empty callouts |
+| image_card | 1 card (gallery/section) | `{asset_id, alt, caption, credit, aspect, contains_text:false}` (asset admitted in catalog with sha + licence) | local committed asset; fixed aspect box; no remote src (R09) | none | alt text mandatory + caption | required with credit | raster with baked text; missing alt; remote src; not in catalog |
```

### R7 — Section 7: complete verbs table

```diff
-| `omp-kit site catalog [--json]` | visual item (list) | worker, director | nouns × lifecycle |
-| `omp-kit site visual show <id>` | visual item (get) | worker | nouns × lifecycle |
-| `omp-kit site visual retire <id>` | visual item (retire) | director | nouns × lifecycle |
-| `omp-kit site extract <url> --out <json>` | reference extract (create) | worker | actor walk |
-| `omp-kit site new <archetype> --out <dir>` | content (create) | worker | actor walk |
-| `omp-kit site render <content.json> <out.html>` | page (create) | worker | actor walk |
-| `omp-kit site check [--browser] <page>` | verdict (check) | worker, verifier | failure modes |
-| `omp-kit site score --reference <json…> <page>` | score (measure) | verifier | actor walk |
-| `omp-kit site selftest` | planted negatives (explain) | verifier, CI | failure modes |
-| `omp-kit site doctor` | spec + catalog integrity (health) | CI, worker | day-2 ladder |
-
-Gaps to build: `catalog`, `visual show/retire`, `extract` as a verb (today it is a scripts/site driver), `new`, `score`, `doctor`.
+| `omp-kit site catalog [--json] [--class <c>]` | visual item (list/filter) | worker, director | nouns × lifecycle |
+| `omp-kit site visual show <id[@version]>` | visual item (get) | worker | nouns × lifecycle |
+| `omp-kit site visual add <item.json>` | visual item (create/version) | worker | nouns × lifecycle |
+| `omp-kit site visual update <id> --bump <major\|minor>` | visual item (new version) | worker | nouns × lifecycle |
+| `omp-kit site visual verify <id[@version]> [--data <json>]` | item contract + executable negative (prove) | worker, verifier, CI | actor walk |
+| `omp-kit site visual render <id[@version]> --data <json> [--out <html>]` | standalone item render (preview) | worker | actor walk |
+| `omp-kit site visual deprecate <id[@version]> [--replaced-by <id>]` | visual item (deprecate) | director | nouns × lifecycle |
+| `omp-kit site visual retire <id[@version>]` | visual item (remove; refuses while pinned) | director | nouns × lifecycle |
+| `omp-kit site spec show [--json]` / `site spec validate` | spec (read/validate) | worker, CI | day-2 ladder |
+| `omp-kit site extract <url\|file> --out <json>` | reference extract (create, with provenance + digest) | worker | actor walk |
+| `omp-kit site reference list` / `show <id>` / `refresh <id>` / `prune <id>` | reference extract store (list/get/update/remove) | worker, director | nouns × lifecycle |
+| `omp-kit site new <archetype> --out <dir>` | content (create, naming id@version) | worker | actor walk |
+| `omp-kit site migrate <site-dir> --to <spec/version>` | content (upgrade) | site maintainer, worker | day-2 ladder |
+| `omp-kit site render <content.json> <out.html>` | page (create; embeds digests) | worker | actor walk |
+| `omp-kit site check --content <content.json> [--browser] <page>` | verdict (check incl. re-render equality) | worker, verifier | failure modes |
+| `omp-kit site score --reference-set <id> <page>` | score (measure + inputs/digests) | verifier | actor walk |
+| `omp-kit site review record <page> --verdict … --reviewer …` / `review show --digest <sha>` | review receipt (create/get/verify) | reviewer (non-author), verifier | actor walk |
+| `omp-kit site report --cohort <id>` | cohort metrics (read from ledger) | director, chief tick | day-2 ladder |
+| `omp-kit site selftest [--item <id>]` | planted negatives (verify code and item coverage) | verifier, CI | failure modes |
+| `omp-kit site doctor [--fix]` | spec + catalog + reference-store integrity (health) | CI, worker | day-2 ladder |
+| `omp-kit site diff <before.html> <after.html>` | page (compare regression) | verifier | day-2 ladder |
+
+Actors: worker, director, verifier, reviewer (non-author, never the page author), site maintainer, CI.
+Gaps to build: catalog, visual add/show/update/deprecate/retire/verify/render, spec show/validate, extract as a verb (wrapping the same scripts/site/extract.mjs implementation, not a fork), reference store verbs, new, migrate, render digest, check --content, score with pinned reference set, review record/show, report, selftest --item, doctor, diff.
```

### R8 — Section 8: reorder and add missing steps

```diff
-1. **Extractor per-visual record + coverage assertion** — extend `extract.mjs` to emit one record per content visual (class, box, primitives, text labels, role/aria, figure/caption, motion) and prove coverage against the DOM count. Ship as `site extract`.
-2. **Reference inventory** — run the extractor on ≥ 6 reference sites, store the extracts with provenance, classify visuals into classes.
-3. **Gap matrix** — our current pages (BTP and companions) vs the classes; each gap names the class and the page that needs it.
-4. **Spec v2 schema** — a visual item contract: id, class, data schema, rest state, motion contract, a11y equivalent, caption contract, refusals, planted negative. `validate.mjs` refuses an incomplete item.
-5. **Build the four missing classes** — live canvas exhibit, diagram set, plate, image card — one item each to start, each with a planted negative. Then extend instruments where the gap matrix demands.
-6. **Template process** — `site new <archetype>` scaffolds content naming catalog ids; each archetype declares required visual classes; `site check` enforces it.
-7. **Ranking instrument** — `site score` with the axes and thresholds above; a planted negative proves it reports an ad-hoc figure as `not_in_catalog` and a missing equivalent as `no_equivalent`.
-8. **Rebuild BTP through the library** — no ad-hoc SVG; replace the three raster share cards; `site score` ≥ median on every axis; 3 non-author passes on the exact bytes.
-9. **Ten cold-start sites by ten agents** — harness clock; the chief tick reports the eight metrics; a finding reopens the spec.
+1. **Extractor record schema v2 + visual-root contract** — define the versioned extract schema (one record per visual: visual root selector/definition, box, primitives, live-text labels, role/aria, figure/caption, motion, source digest; provenance fields url/fetched_at/extractor_version/viewports/sha256; visual coverage assertion `visual_roots_recorded === visual_roots_total`), a golden fixture, and the scoring viewport set matching tier-B. Ship `site extract`. Schema is frozen before any reference is stored.
+2. **Class taxonomy + reference inventory** — classify into classes using criteria in the spec; run the pinned extractor on the frozen reference set (homepages with ≥1 content visual; exclude non-homepages like the spec-evolution-lab page; document exclusions); store extracts with provenance and sha; derive archetype → required visual class incidence from the extracts and record it in the spec (`measured_basis` style).
+3. **Gap matrix** — our current pages (BTP and companions) and the archetype→class map vs the catalog; each gap names class, page and the item count the class needs.
+4. **Spec v2 item contract + v1 instrument admission** — item contract `{id, version, class, role, data schema, rest state, motion (incl. consequence), a11y equivalent contract, caption contract, what_it_shows, refusals, executable planted negative, min size}`; `site spec validate` refuses incomplete items; re-admit the 8 v1 instruments as v2 items with unchanged render contracts plus caption/refusal/negative fields; `site catalog`, `site visual show/verify/render`, `site selftest --item`.
+5. **Renderer and gate changes (the NP gates)** — remove raw `svg` slot and close content schema; emit `data-visual="id@version"`, `data-source`, content-digest, renderer-version; implement R34–R43 and DOM-level visual walk with re-render subtree equality; fix R17 to compare no-JS/reduced-motion render state and drop the blanket CSS as proof; add per-item executable negatives; `check --content`.
+6. **Build the four missing classes** (parallelizable among classes after step 5's contract) — live canvas exhibit (hero + figure), diagram set, plate, image card — each per §6.1 with executable planted negatives; extend instruments where the gap matrix demands.
+7. **Template process** — `site new <archetype>` scaffolds content naming `id@version`; archetype declarations from step 2; `site check` enforces archetype class requirements.
+8. **Ranking instrument** — `site score` with the pinned reference set, defined viewport, two axis families (reference-comparable vs absolute contract), per-axis planted negatives, JSON rows with values/median/threshold, exit codes; register reference set digests.
+9. **Review protocol + receipts** — `site review record/show`; receipt schema bound to page+content digest, non-author reviewer, cues; `R43` check and verification command.
+10. **Rebuild BTP through the library** — no ad-hoc SVG/svg slot; `check --content` green, `score` pass on all axes, 3 verified non-author receipts on exact bytes. (Share-card OG replacement, if kept, is a separate spec surface, not an on-page item.)
+11. **One integrator cold-start site + metrics emission** — `site report` ledger from render/check/score/review events; harness clock; fix harness defects before cohort exposure.
+12. **Ten cold-start sites by ten agents** — cohort run; chief tick reports the eight metrics from `site report`; findings reopen the spec.
```

### R9 — Section 9 scope: clarify what "additive" means and the image-card asset decision

```diff
-- No new dependency for image generation; the visuals are SVG/Canvas produced by the generator.
-- No change to the release path or the spec-v1 instruments' contracts (additions only; v2 is additive).
+- No new dependency for image generation; diagrams, exhibits, plates are SVG/Canvas produced by the generator. Image cards use committed local assets admitted through the catalog with recorded provenance/licence and a `contains_text:false` attestation; the attestation tool must already be present in the toolchain or the card class is deferred — do not assume OCR/vision exists.
+- No change to the release path or the spec-v1 instruments' rendering contracts; v2 is additive at the item layer (re-admission, versioning, caption/refusal/planted-negative metadata, and the gate checks around them) and v1 content must migrate via `site migrate`, not by re-interpretation.
```

---

# What I would not change and why

- **The core thesis (§1, §3.1).** The extraction facts are real and decisive: reference pages carry 0–4 canvases and 35–486 inline SVG elements, 0–13 rasters; `instruments.mjs` has no canvas implementation at all (grep confirms zero `canvas` references). So the work is a visual vocabulary rendered from data, not a raster library. Keep.
- **The one-catalog, rendered-from-data, rest-state-first principle.** The v1 instruments' shared contract (`instruments.json`) is the right model and already validated by `validate.mjs` (declared data/rest/motion/a11y/min_h matched against implementation). Keeping that principle for new classes is correct.
- **Refusal-code discipline with planted negatives.** `refusals.json` enforces condition/hazard/approver/planted_negative on every code; the planted-negative discipline is the strongest part of the existing harness. Extending it (executably) is right — do not weaken it to prose.
- **Closing the gallery raw-SVG path and replacing BTP's baked-text share cards as a goal.** F6-01 is real and the BTP finding is concrete. Keep the goal; just separate OG cards from on-page items.
- **UNVERIFIED-never-PASS for the browser tier and score provenance.** Keep and extend: `check.mjs:255` already reports UNVERIFIED when Playwright is absent; `score` must do the same for unpinned inputs.
- **Level 2 forbidding vanity metrics.** Correct and rare; keep, but add the event ledger (R4) so the metrics have a source.
- **Keeping extraction and checking in the same reusable modules** (`extractInPage` serialized for both browser tool and Playwright; one `runChecks` used by CLI and negatives). Keep that single-implementation pattern for the new visual record extractor and DOM visual walk.
- **The additive stance for spec v1 tokens/grammar/refusals.** Do not tempt a rewrite of tokens/archetypes; add refusal codes and v2 item schema alongside v1, migrate content explicitly.

---

# What is missing that the plan cannot fix in plan space

- **The actual axis values.** No per-visual reference medians exist yet; `extract.mjs` today records only aggregate SVG counts (`svg.count`, `total_paths`, `viewboxes`, `with_text`) and no fetched_at/version/digest. The scoring thresholds, the frozen reference set (which sites, which viewports, exclusion of `ftlab` and zero-visual `cp` or not), and whether our generated HTML can honestly beat reference transfer/byte numbers are empirical results that must come from running the revised extractor. This plan cannot state the thresholds; it can only state how they will be computed and pinned.
- **Whether a canvas exhibit can meet a no-JS rest-state + reduced-motion equality bar at acceptable size and interaction cost.** That depends on building one and measuring it (render parity, rAF pause behavior, bytes, keyboard path). The plan can specify the contract; it cannot know if the first item passes without a spike.
- **Text-in-raster detection capability.** `check.mjs` currently does distance-in-colour maths in pure JS. Whether an in-toolchain OCR/vision attestation exists for image-card admission is an environment fact (and a dependency decision that §9 currently forbids). Until that is resolved, the image-card class has no enforceable NP-1 gate; the plan should assume the class is blocked or uses an existing fleet tool, not hand-wave "refuse pixels containing text".
- **The actual BTP/companion content facts.** Which visuals the gap matrix needs, how many items per class, and whether the 8 archetypes' required classes are satisfied by 12–20 items is discovered by running the extractor on our pages and comparing against the reference classification. §8's counts must come out of that run.
- **Reviewer availability and independence (NP-12).** Three non-author passes on exact bytes require three independent reviewer identities in the harness (human or distinct agent with a recorded identity/author check). Whether the fleet has that and how "non-author" is enforced (identity ledger vs declaration) is an operational fact, not a plan artifact.
- **Playwright availability in every CI/worker environment.** R12–R17 and every new browser-tier check (no-JS render, reduced-motion equality, canvas pause) degrade to UNVERIFIED without Playwright (`tierb.mjs:84-88`). The plan cannot make the environment provide it; it can only refuse to pass without it, which means the actual gate is only as strong as the runner image — to be verified on the installed binary in the cut (`bun var/agent-tmp/visual-inventory.mjs`-style probe plus `playwright` presence).
- **The median's statistical meaning.** With n = 6 (or fewer after exclusions), "≥ median on every axis" is a descriptive threshold, not a statistical claim; three non-author passes cannot fix n = 6. If the intent is "parity with the references" as a directional target, that is fine, but it should not be defended later as a significance claim the data cannot support.