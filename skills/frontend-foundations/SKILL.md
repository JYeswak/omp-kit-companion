---
name: frontend-foundations
description: Use when building, changing or reviewing any web front end — pages, components, styles, motion, dashboards, or design tokens — to decide all 30 foundations and answer what questions are not asked yet, build from the defaults, and verify before ship.
---

# Frontend foundations

Every front end in every kit project goes through this skill; the conveyor and land refuse it otherwise.

Decide first, then build. Every web front end must answer the same 30
questions (F0–F29 in `references/foundations.md`) before it ships, and
answer the owner questions those 30 do not ask (`questionsNotAsked`).

All script paths below are relative to this skill directory
(`skills/frontend-foundations/`), never to any client checkout. The only
client file the skill ever needs is an optional overlay; everything else
resolves inside the skill.

## Quality is measured, not judged

A pinned build passed 12 of 12 verifiers while its pages stayed unreadable.
Measured by `scripts/copy-check.mjs`, its general page held 5,173 open
words. Its sentences ran to 50 words. Its technical page held 9,371. A
rewrite cut them to 2,483 and 5,534, with no general sentence over 20
words. A blind cold-reader panel read the old build beside each round of
the rewrite. In the first two rounds, three of four readers stopped early
on the old build. Both general readers finished the rewrite (2026-12-15,
blind files and reports in the site repository's
`reviews/cold-reader-panel-2026-12-15/`).

Words are a ceiling, not the goal. Define each term a general reader meets
at first use, in plain words. On 2026-12-15 a rewrite that cut the
definitions lost two of three new general readers to the longer old page.
With the definitions back, three more new readers all preferred it.

Measure what can be measured. Word counts, sentence length, punctuation,
contrast and timing each get a verifier. For F18, declare
`node <skill>/scripts/copy-check.mjs --budget copy.budget.json` as the
verifier in `frontend.foundations.json`. It replaces the placeholder
`verifiers/F18.mjs` that init writes. The gate then fails the build when
it exits nonzero. Start the budget from
`references/copy.budget.example.json`; page paths are relative to the
budget file. Open words may not grow between publishes without the
owner's yes. Pass the last published report with
`--baseline <report.json>`. Copy-check then fails on growth, and on a
budget page the report lacks.

## The workflow, in order

0. **Story before pixels (Joshua, 2026-12-18, J-2026-12-18-27).** Before any
   foundation, token or render, write the page's story in
   `frontend.foundations.json` under `story`: one `thesis` (the sentence the
   reader should believe after ten seconds), 3–7 `beats` in order, each with
   `finding` (what changed), `evidence` (source file and field, or ledger id,
   and the value), `turningPoint` (the decision that caused it, in the
   owner's own words where they exist), `cost` (what it cost or saved), and
   `visual` (what the reader sees operating, never a count on its own). A
   number earns a place on the page only by proving a beat; volume counts
   (commits, tasks, releases) are activity, not change, and never lead. The
   hero is the first beat shown working. A page that passes every score axis
   and has no story is not done: `site score` measures ink, not argument. For
   a data or year-in-review page, take the findings from the census's ranked
   story layer, never from a fresh hand count. Show the owner the story spine
   in plain text and get a yes before step 2.
1. **Decide all foundations first.** Run
   `node <skill>/scripts/init.mjs [--out frontend.foundations.json] [--build-dir dist]`
   in the project. It writes `frontend.foundations.json` (merging into an
   existing file keeps its `story` and your choices): every foundation
   listed as `"default"` or `"override: <value>"`, each with either a
   `verifier` command (`verifiers/<ID>.mjs`, which you implement) or a
   `judge` note where only human judgment counts (owner accept, UNVERIFIED
   pipeline). Fill in every override before building. The file also names
   `buildDir`: the served build directory the results bind to.
   Use `<look>.frontend.foundations.json` when a directory serves named looks.
   **Ask what questions we are not asking.** Before accepting the 30 as the
   whole set, list what the owner and the paying user would ask that F0–F29
   do not (Joshua, 2026-12-17: "we need our frontend foundations asking the
   questions I would and better"). Start from the owner's bank in
   `references/foundations.md` (Q1–Q13: how many boxes and are they one
   shape; the screen's one job; what changes by role, time, place and job
   stage; the field test; empty, error and offline; progress and done; the
   app's unit; who sees what; first day; platform gifts; phone vs tablet;
   the measured success bar), add any the project raises, and write each
   with its answer into `questionsNotAsked` in `frontend.foundations.json`
   — a decision, `"not relevant: <reason>"`, or `"open: <what settles
   it>"`. The gate refuses a missing, empty or unanswered list, so this
   pass cannot be skipped. Re-ask it before ship.
2. **Pick a reference picture the owner chose.** One rendered exemplar,
   not a description. If there is no owner-picked picture, stop and ask.
3. **Bake off directions for a new design** (J-2026-12-05-13). Render 2–4
   genuinely different directions (composition, type and palette, not
   shades of one idea), each shown full-page beside the reference picture
   with one line on how it differs. The owner picks one; record the pick
   and the reason in `frontend.foundations.json`. A screen that extends an
   already-picked direction needs no bake-off and never revives a rejected
   one without the owner's say-so.
4. **Write the picked direction's system down before building.** Fonts and
   weights, type steps, each colour and the job it does, spacing rhythm,
   radii, borders, shadows, image crop and treatment, copy tone, and the
   one composition idea the layout hangs on. Later screens take only these
   values; a new font, colour, radius, shadow or decoration needs an ADR
   and the owner's yes. A new element takes its system from the nearest
   element of the same kind in the direction.
5. **Build from the defaults, with the direction frozen.** Tokens →
   primitives (copy-in) → components → pattern. Light canvas, one accent.
   A client overlay changes hues, logo and type accent only. Port the
   picked direction faithfully: wire links, forms and data and fix broken
   markup, but change no look. Before reporting done, open every screen
   side by side with the direction, full page, top to bottom, and fix what
   does not look same-designer. Change the look only on the owner's
   instruction, and only what was asked.
 6. **Run every verifier through the gate — never by hand.** Implement each
   `verifiers/<ID>.mjs` as an executable that exits 0/1 with deterministic
   stdout, then run `omp-kit frontend check` in the decisions directory. It
   auto-selects a sole look; use `--look NAME` to pick one or `--all` to
   explicitly check every look when several exist.
   This executes trusted commands from `frontend.foundations.json`: review
   those commands before running a checker from an untrusted checkout. The gate runs every
   verifier itself (argv, bounded time, no shell), records the real exit
   plus a hash of the real output, and binds the results to
   two digests: the build digest (sorted paths + contents of `buildDir`)
   and the criteria digest (bytes of `frontend.foundations.json`). A
   foundation passes only on its own verifier's run — recorded exits,
   saved-output snippets and legacy `evidence` fields are never trusted —
   and the run also refuses a `questionsNotAsked` pass that is missing or
   unanswered. A passing run writes a receipt beside the decisions file:
   `frontend.receipt.json` for the default file, or
   `<look>.frontend.receipt.json` for a named look. The receipt seals the
   verifier results with the criteria digest, build digest, screenshot
   inventory (`screenshots/` inside `buildDir`) and the clean source commit;
   a dirty tree writes `sourceCommit: null`, which cannot close a UI bead.
   `--evidence <file>` rechecks a sealed evidence file and refuses anything
   whose build or criteria digest no longer matches, and `--write-evidence
   <file>` seals one explicitly instead of the automatic receipt.
   Keep evidence and approval outside `buildDir`; the gate refuses inputs
   that change during verification. Ship only when the gate passes.
7. **Owner approval for the shipping gate.** Judge items (`F0` owner
   accept, `F22` event pipeline, anything you mark `judge`) report
   `NEEDS_JUDGE`, never PASS. For deploy, the owner records the exact
   digests: `frontend.approval.json` names `decision: "approve"`,
   `buildDigest`, `criteriaDigest` and `approver`. Then
   `omp-kit frontend check --require-approval --approval frontend.approval.json`
   refuses when the record is missing or names other digests. No approval
   is ever inferred.
   The record is an explicit owner attestation, not authentication or a
   cryptographic signature; a trusted owner must author it after reviewing
   the rendered build. The gate never creates approval records.
 8. **Show the owner the rendered page, never words.** Screenshots or the
    live page beside the picked direction and the reference picture.
    Reviews judge pixels.
    **2026-12-02 (J-2026-12-02-15):** Track design work with one UI bead per
    look. The design judge is not a gate until it fails a planted broken page.
    Q99 means side-by-side visual comparison against the reference sites
    Joshua picked; neither lint nor a cheap judge can stand in for it.
    Before claiming readiness or closing, pass every look on the exact build.
    A receipt covering `NEEDS_JUDGE` also requires a project-local approval
    record whose approver is not the build author. Add `calibration` to that
    record: `sourceCommit` is the full clean commit, `good` names a build
    screenshot `digest` with `verdict: "pass"`, and `broken` names a
    distinct screenshot `digest`, a project-relative `image` path outside
    the served build, and `verdict: "fail"`. The approver opens both
    renders and applies the same visual bar to both before recording these
    results. Keep these review artifacts out of the source changes (for
    example, in a Git-ignored `review/` directory). This is the independent
    owner's attestation, not authentication or a visual scoring algorithm.
    For a UI close, check every look in the clean checkout of the export
    (`--all` for multiple looks) and keep its per-look evidence files. The
    independent design `VERIFIED` record must name `screenshot sha256:<digest>`
    of the actual image the reviewer opened, stored under `screenshots/` inside
    a verified `buildDir`. Include `look <name>` in the record for a directory
    with multiple looks. The receipt, not a copied evidence file, is what the
    close gate and the readiness guard read. Both rerun the verifiers against
    the current build and compare the observed exits and output with the receipt.

**Passing the checks is a floor, never approval (Joshua, 2026-12-18,
J-2026-12-18-36).** `site check` and `site score` measure structure, counts and
sizes; a page that passes all of them can still be a bad page (the rebuilt BTP
page passed 29/29 and 6/6 and Joshua rejected it). No page is deployed,
previewed or handed to the owner as a deliverable until the owner has approved
its story (step 0) and picked one of 2-4 rendered directions (step 3), and
every review of the exact page digest (truth, composition, accessibility) is
pass: a HOLD from any review stops the deploy. Deploy only through `omp-kit
site publish` (SITEPUBLISH1 ompkit-1qm5qw) once it ships.

**The kit proves itself on the best before it builds ours (Joshua, 2026-12-18,
J-2026-12-18-37).** The frontend pipeline must reproduce 10-20 reference sites
(Jeffrey's best) and 5-10 best-in-class apps from content and scripted steps
alone, scored at 390, 1024 and 1440 wide against each original's own run-to-run
noise (apps by scripted journeys), before any of our pages is built through
it. Generated files are hash-bound to the generator: a hand-edited page fails.
When the CLI cannot build a page, fix the CLI, never the page (REPRO1).

To preview the foundations as a page:
`node <skill>/scripts/build-reference.mjs [--overlay <file>] [--out <file>]`.
It renders the interactive reference from `references/foundations.md`.
The overlay is optional: without `--overlay` it renders the stock look,
so the preview works with no client files present. An explicit unreadable
overlay is an error, not a silently substituted brand. The `.md` is the
source of truth; never hand-edit the page.

## The site pipeline, and what it replaces

A page is generated, never hand-edited. `omp-kit site` is the installed path:

```sh
omp-kit site render content.json out.html   # refuses a slot it cannot fill, by code
omp-kit site check out.html --browser       # 24 static + 5 browser rules on the bytes
omp-kit site selftest                       # 24 planted negatives (21 page, 3 token); each must fire
omp-kit site metrics --dir <cohort>         # the five numbers the tick reports
```

**Review artifacts are private and name their renderer.** The private review
artifact, and only it, carries the actual renderer's harness identity in
`<meta name="rendered-by" content="<AGENT_NAME>">`; the public reproducible
renderer stays byte-identical across seats and emits no such marker. The
non-author reviewer reviews the exact bytes of that private review artifact,
and the review receipt's `page_sha256` is the digest of those exact bytes
(`scripts/site/review.mjs`: `page digest does not match these bytes` refuses
any other copy). A page without the marker refuses closed: `review.mjs` and
`site-publish.ts` read the marker from the page bytes and reject a page that
names no rendered-by seat (`SKILL.md` prose or a receipt field cannot supply
it), because without the renderer seat a non-author pass cannot be
established. Appending a label only to the receipt does not prove a different
renderer: the receipt's `author_id` is ignored on validation, the page's
marker is re-read from the exact bytes, and a changed page no longer matches
the receipt digest. Never publish the reviewer or renderer identity, never
hand-edit the deterministic published bytes, never claim a digest survived
stripping the marker, and never bypass the exact-page digest check. Keep
review artifacts out of source changes and the served build.

The decisions live in `reference/spec/v1/`: 45 tokens, each carrying the measurement that
produced it; 8 archetypes with required slots; 32 refusal codes, each with a hazard, an approver
and a planted negative; 8 instrument contracts. An instrument whose data cannot fill its
contract is refused (R32): a state machine without a verdict on every state, a comparison with
one series, a console without an exit code, a plot without labelled points. That rule alone
ended the largest review class — seven of ten cold-start pages carried an instrument that
looked full and was empty.

An instrument renders its rest state without JavaScript; below 40rem the same data renders as a
table; `prefers-reduced-motion` stops every animation through longhand properties (a shorthand
`animation:none` serialises as `animation:auto` in WebKit and does nothing). Token indirection
must be namespaced (`--c-text:var(--text,…)`): a self-referential `--text:var(--text,…)` is
invalid at computed-value time and paints text black on black.

Measured 2026-12-17 on a ten-page cold start with three models: 10/10 green, zero hand edits
(verified by re-rendering each content file and byte-comparing), zero refusals, and after the
contract rule an independent read returned 0 decision findings and 5 content findings. The fleet
metric is `omp-kit site metrics --dir <cohort>`: decisions_open, hand_fixes per site,
first_pass_yield, slowest time to green, decision findings per site. The hand-fix number compares
a shipped page with a fresh render under the current generator, so a generator change makes old
pages differ: regenerate, then re-measure.

Two rules about that metric, learned the hard way on 2026-12-17. **A self-report is not a
measurement.** The first cohort carried `{"minutes": 10, "source": "agent self-report"}` on three
sites; with a `<=` comparator the tick called a stated bar of "under ten minutes" met. Only
`source: harness` (a clock the harness took around the run) feeds the aggregate; self-reported
values are listed under `time_coverage` and never averaged in, and the bar is strict. **A check
that reads the token registry needs a token-level negative.** R04, R05 and R06 — the rules that
caught the accent-as-state and dE-1.5 colour failures — had no planted negative at all, because
the suite mutated only rendered HTML and those three read `tokens.json`. They now mutate a token
set and call `runChecks(html, tk)`; a rule with no negative is an unproven rule, whatever its code.

Portability: Bun plus Playwright, no Mac dependency. On a Linux worker,
`bun add playwright && ./node_modules/.bin/playwright install --only-shell chromium && ./node_modules/.bin/playwright install-deps chromium`.
Without Playwright the browser rules report UNVERIFIED and the check exits 2, never green.

## Rules

- The light canvas + one accent look is a **default overlay**, never
  mandatory. A project may go dark or multi-accent by overriding F5 in
  writing (with an ADR).
- A client overlay **overrides only what differs** (hues, logo, type
  accent). Structure, spacing, semantics and abnormal colours stay shared.
- Verifiers must be deterministic: same build, same output bytes. The gate
  hashes stdout+stderr and refuses evidence that disagrees with a live run.
- **Never fork.** A client needing a new pattern contributes it back to the
  shared components instead.
- **The 30 are a floor, not the ceiling.** A round or a project that settles
  every foundation but never asks what the owner would ask next is not done;
  add the question to the bank (in `references/foundations.md`, from the
  owner's words) and answer it in `questionsNotAsked`.
- **A headline is a claim the body pays off, never a caption or a question
  (HEADLINECHECK1, 2026-12-19, ompkit-headlinecheck1-x0f32).** The negative
  pattern, ported from the shipped Beyond the Prompt checker: "The button
  looked ready. My iPad said otherwise." (an anecdote — a personal device as
  prop, no claim, no stake) and "What makes a build ready to ship?" (a generic
  interrogative any competitor's page also answers). The gate's `headline`
  check (`scripts/check.mjs`, predicates in `scripts/headline.mjs`) refuses an
  `<h1>` that is a question, names a device or vendor, carries no verb of
  consequence, falls outside 12–110 characters, or is a single phrase; a page
  is exempt only by a reasoned `headline.exempt` entry in the decisions file.
