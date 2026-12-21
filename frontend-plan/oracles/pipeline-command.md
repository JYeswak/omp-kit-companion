# Oracle: pipeline command (frozen 2026-12-21)

- One repo-owned script, frontend-plan/pipeline-command.sh, takes content
  plus preset plus library through render, gates and score and emits two
  to four directions with score rows; never a scratch script.
- Render: scripts/site/render.mjs via `omp-kit site render <content.json>
  <out.html>`; refuses a slot the content cannot fill (src/site.ts:71-84).
- Review: scripts/site/review.mjs record/show binds renderer sessions to
  page digests; level 1 needs 3 distinct passing seats, zero failing.
- Score: scripts/site/score.mjs via `omp-kit site score <page-extract>
  <reference-extract>...`; one row per axis (src/site.ts:215).
- Six axes (score.mjs AXES): floors rest_state 1.0, a11y_equivalent 1.0,
  hero_is_live_object 1; composition hero_dominance, svg_with_labels
  against the reference median; band visual_count in [2,10].
- Fixtures live in scripts/site/fixtures/; check.mjs judges a page;
  check-negatives.mjs and render-negatives.mjs hold the planted cases.
- scores.json is JSONL, one row per axis (6 rows); each row names axis,
  viewport width (390 or 1440) and substitution. The planted fixture
  frontend-plan/fixtures/defective-scores.json holds one axis and no
  viewports and must fail the six-row check.
- Empty content refuses before render: the planted fixture
  frontend-plan/fixtures/pipeline-empty.json must exit the script
  nonzero.
