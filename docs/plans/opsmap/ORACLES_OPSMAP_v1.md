# OPSMAP1 (revision 7): independent expected observations

Expected observations, not execution receipts. An examiner compares the parent assertion and each named
mutation on the candidate. Every planted run uses the identical named test selector as its control and
counts the pass/fail lines (`N pass`, `M fail`).

## manifest (tests/cli/lifecycle.test.ts)

Both tests load the module from `process.env.LIFECYCLE_MODULE` when set (the planted parent copy),
otherwise `../../src/lifecycle.ts`. Parent anchor: `src/lifecycle.ts` / `validateLifecycleManifest`.

`OPSMAP1 manifest v2 links` fits the fixture version 2 manifest with every row carrying `links:[{to,via}]`,
top-level `speeds` and `breaks` and expects `validateLifecycleManifest(fixture, root)` to equal `[]`.
It then mutates one link at a time and expects the named finding:
- unknown `to` -> exactly one finding starting `LIFECYCLE_LINK_UNKNOWN_PHASE:`;
- row without `links` -> `LIFECYCLE_LINK_MISSING:`;
- `via` entry neither a registry verb nor an existing repo path -> `LIFECYCLE_LINK_VIA_UNRESOLVED:`;
- `version: 3` -> `LIFECYCLE_MANIFEST_VERSION:`;
- a version 1 manifest (no links/speeds/breaks) -> `[]` (v1 preserved).

`OPSMAP1 manifest v2 facets` fits the same fixture and mutates:
- `speeds` absent -> `LIFECYCLE_SPEEDS_MISSING:`;
- a speeds row with an empty `unit` or a duplicate `name` -> `LIFECYCLE_SPEEDS_INVALID:`;
- `breaks` absent -> `LIFECYCLE_BREAKS_MISSING:`;
- a break naming an unknown phase -> `LIFECYCLE_BREAKS_UNKNOWN_PHASE:`;
- a break row missing `class` -> `LIFECYCLE_BREAKS_INVALID:`.

Planted at parent (`LIFECYCLE_MODULE` = parent `src/lifecycle.ts` copy): both tests fail because the parent
returns `LIFECYCLE_MANIFEST_VERSION: manifest version must be 1` for the version 2 fixture instead of the
expected link or facet code; the assertion names the expected code and the received findings. Control: each
test reports `1 pass`.

## map-render (tests/cli/operations-map.test.ts)

`OPSMAP1 render link chain` loads `renderLifecycleDoc`, `renderOperationsMapDoc` and `OperationMetrics` from
`process.env.LIFECYCLE_MODULE` when set, otherwise `../../src/lifecycle.ts`. Parent anchor:
`src/lifecycle.ts` / `renderLifecycleDoc`.

- Control: `renderLifecycleDoc(v2Fixture)` contains a `## Links` section with one line per link
  (`phase -> to: via entries` or `gap` when `via` is empty); `renderOperationsMapDoc(manifest, metrics)`
  equals an independent expected literal string written in the test (golden bytes, not a re-render), which
  contains the frontmatter, the generated marker, `flowchart LR` with one edge per link labelled by `via` or
  `gap`, the Speeds table rows, a mapped break row (`BLOCKED:plan-gate` under phase `plan`, count 20), a
  mapped family member (`BLOCKED:ROLE_TIMEOUT` under phase `build`, count 1) and its sibling
  (`BLOCKED:ROLE_NO_RESULT` under `build`, count 5), an Unmapped row for a class absent from `breaks`
  (`BLOCKED:mystery`, count 2), the CLOSED count reported separately from breaks (17), the edge label
  `value` on the operate to measure-value link, and the Gaps list; the output
  matches no ISO date or time token (`/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/` absent, `2026-` absent); a metric
  with `unknown: true` renders `UNKNOWN` and never `0`.
- Determinism: the golden equality is the determinism assertion; a constant injected clock changes the
  golden and the no-date assertion. No two clock reads are compared.
- Planted at parent: the parent `renderLifecycleDoc` has no `## Links` section, so the first assertion fails
  after the module loads (named assertion, not a missing export). Control: `1 pass`.

## derive (tests/cli/operations-map.test.ts)

All three selectors run the script named by `process.env.OPSMAP_SCRIPT` (the planted parent copy) or
`scripts/lifecycle-check.ts` as a child process against a fixture root. Parent anchor:
`scripts/lifecycle-check.ts` / `main`.

Fixture ledger mirrors the native shape (src/bead-pipeline.ts:176-202 and src/planning-stations.ts:76-107):
files `<bead>.json` or `<bead>.attempt<N>.json` with `v:1, bead, repo, attempt, state`; one `state` per
file; `*.result.json` excluded; duplicate `(bead, attempt)` keeps the newest mtime; a ledger whose `repo`
does not resolve to the fixture root is ignored; terminal classes CLOSED, BLOCKED:*, PARKED:*, CANCELLED:*
count and ADMITTED/BUILDING/REVIEWING/LANDING/VERIFYING/DEFERRED:* are ignored; at most the newest 100
terminal attempts count. Land-tip rows follow src/land.ts:517-545 `{version:1, at, event, candidate, base,
elapsed_ms}`.

`OPSMAP1 derive fixture counts`:
- ledger fixture: `a.json` CLOSED (newer mtime), `a.attempt1.json` BLOCKED:plan-gate (older, deduped),
  `b.json` BLOCKED:needs-spec, `c.result.json` ignored, `d.json` with repo other-dir ignored,
  `e.json` ADMITTED (ignored) -> sampled_attempts 2, end_states {CLOSED:1, "BLOCKED:needs-spec":1}.
- events fixture: rows PUBLISHED 100, PUBLISHED 300, PUBLISHED 500, PUBLISHED 900, NOT_TIP 50 ->
  event_count 5, by_event {PUBLISHED:4, NOT_TIP:1}, elapsed_ms n 4, median 300 (lower median
  sorted[floor((4-1)/2)] = 300, not the conventional 400), p95 sorted[ceil(0.95*4)-1] = sorted[3] = 900.
- second run with shuffled equal-order mtimes is byte-identical; the written metrics equal these numbers.
- Planted at parent: the parent script rejects `--operations-map-derive` with exit 2 and a usage line; the
  test expecting exit 0 and the metrics file fails with `expect(rc).toBe(0)` (named assertion). Control:
  `1 pass`.

`OPSMAP1 derive absent source UNKNOWN`:
- root with events only (no `var/pipeline` directory): `land_tip` computed (median 300) and
  `conveyor.unknown` true, `end_states` `{}` never 0;
- root with ledger only (no git-dir events file): conveyor computed, `land_tip.unknown` true;
- root with neither: both `unknown` true.
- Planted at parent: parent exits 2 (same flag rejection); control `1 pass`.

`OPSMAP1 doc drift` (clean export, no `.git`, no untracked files):
- fixture with matching `docs/lifecycle.json`, `docs/operations-map.metrics.json` and
  `docs/operations-map.md`: `bun <script> --operations-map-check --root <fixture>` exits 0;
- mutating one numbers value in the doc: exits 1 printing
  `OPSMAP_DOC_DRIFT: docs/operations-map.md does not match docs/lifecycle.json and docs/operations-map.metrics.json`;
- deleting the doc: exits 1 `OPSMAP_DOC_ABSENT:`; removing the snapshot: exits 1 `OPSMAP_METRICS_ABSENT:`.
- Planted at parent: parent exits 2 on the unknown flag; control `1 pass`.

## gate (tests/cli/operations-map.test.ts)

`OPSMAP1 gate ci registration` reads `.github/workflows/ci.yml` and `.github/workflows/ci-long.yml` (with
`process.env.OPSMAP_CI` overriding ci.yml for the planted run). Parent anchor: `.github/workflows/ci.yml` /
`lifecycle` (word in the existing lifecycle-check step).

- Control: parse each workflow's `jobs.<job>.steps`; find the active step whose `run` is
  `bun scripts/lifecycle-check.ts --check` (the lifecycle manifest step) and record its job id and its exact
  `if` value; assert that exact value is `matrix.suite == 'core' || matrix.suite == 'core-1'`; assert the
  same job holds an active (non-comment, not `if: false`) step whose trimmed `run` equals exactly
  `bun scripts/lifecycle-check.ts --operations-map-check` (no prefix, suffix, shell chaining such as
  `|| true`, or environment prefix), whose `if` equals the lifecycle step's condition exactly, and whose
  `continue-on-error` is absent or false. Run the registered command (`bun scripts/lifecycle-check.ts
  --operations-map-check --root <fixture>`) against a matching fixture (rc 0) and a document with one
  mutated value (rc 1 and `OPSMAP_DOC_DRIFT`).
- Negative specimens rejected by the same assertions: an operations-map step whose `if` is
  `matrix.suite == 'core'` (drops `core-1`, so sharded push runs skip it); a commented-out step line; a step
  with `if: false`; an operations-map step in a different job; a step whose `run` is
  `echo bun scripts/lifecycle-check.ts --operations-map-check`; a step whose `run` is
  `bun scripts/lifecycle-check.ts --operations-map-check || true`; a step with `continue-on-error: true`.
- Planted at parent (`OPSMAP_CI` = parent `ci.yml` copy): the same-job step assertion fails because the
  parent has the lifecycle-check step but no operations-map step. Control: `1 pass`.

## derive census split (tests/cli/operations-map.test.ts)

`OPSMAP1 derive census root split` runs the script named by `process.env.OPSMAP_SCRIPT` (planted parent) or
`scripts/lifecycle-check.ts` with `--operations-map-derive --census-root <source> --root <output>`.

- Source fixture (census root): a git dir at `<source>/.git/omp-kit/land-tip-events.jsonl` with 4 PUBLISHED
  rows [100,300,500,900] and one NOT_TIP row; `<source>/var/pipeline` with `a.json` CLOSED, `a.attempt1.json`
  BLOCKED:plan-gate (older, deduped), `b.json` BLOCKED:needs-spec, `c.result.json` ignored, `d.json` repo
  other-dir ignored. Source root is made read-only-checksummed: record the sorted list of relative paths,
  sizes and mtimes (or sha256) before and after the run; they are unchanged after (no file written under
  <source>).
- Output fixture root: seeded with a valid version 2 manifest at `docs/lifecycle.json` (rows with links,
  speeds, breaks; each row's doc and test path is a fixture-local file created in the root, e.g. `doc.md` and
  `test.ts`, as in tests/cli/lifecycle.test.ts fixtureManifest) so manifest validation passes on that root;
  the two generated outputs `docs/operations-map.metrics.json` and `docs/operations-map.md` are absent before
  the run. No `.git`, no ledger directory, no files beyond the manifest and its referenced paths. After the
  run the root holds both outputs: land_tip n 4 median 300 p95 900; conveyor sampled_attempts 2, end_states
  {CLOSED:1, "BLOCKED:needs-spec":1}, neither unknown; `docs/operations-map.md` equals the golden for those
  inputs; a second run is byte-identical.
- Planted at parent: the parent script rejects `--operations-map-derive` with exit 2; control `1 pass`.

## shipped breaks map (tests/cli/operations-map.test.ts)

`OPSMAP1 shipped breaks map` runs the script named by `process.env.OPSMAP_SCRIPT` (planted parent) or
`scripts/lifecycle-check.ts` with `--operations-map-derive --census-root <source> --root <output>`.

- Census fixture: `<source>/var/pipeline` holds one terminal ledger per state class for the 23 states of the
  2026-12-22 census (the 21 concrete non-CLOSED classes, CLOSED, and one unknown class `BLOCKED:mystery`),
  each `v:1` ledger naming the census root as its `repo`, plus an events file with 2 PUBLISHED rows.
- Output fixture root: a copy of the shipped `docs/lifecycle.json`, copies of every doc path and test path it
  names, and a copy of every file-backed `via` target it names (the repo-relative links such as
  `scripts/release-local.sh`), at the same relative paths, so `validateLifecycleManifest` passes on that root
  (scripts/lifecycle-check.ts:66-70 resolves file-backed `via` entries); the two generated outputs are absent
  before the run and produced by this derive run (the snapshot is derive OUTPUT, never its input).
- Shipped handoffs and speeds asserted independently in the same test: the shipped manifest carries exactly
  these eleven links — discover -> validate via `intake`; validate -> plan via [] (gap); plan -> build via
  `planning convert`; build -> verify via `land`; verify -> release via `verify`; release -> launch via
  `scripts/release-local.sh`; launch -> operate via `milestone launch`; operate -> measure-value via
  `value`; measure-value -> revenue via [] (gap); revenue -> learn via [] (gap); learn -> discover via
  `mine`, `lessons add`; and exactly these two speed descriptors — `land_tip_elapsed` (source
  `git-dir:omp-kit/land-tip-events.jsonl`, field `elapsed_ms`, unit `ms`) and `conveyor_end_states` (source
  `dir:var/pipeline`, field `state`, unit `count`). The rendered `docs/operations-map.md` shows an edge per
  non-gap link with its label and a `gap` edge for each empty `via`.
- Negative specimens required to fail the assertion (manifest copy in the output fixture): a link redirected
  (build -> verify changed to `planning convert` or verify -> release `to` changed to `launch`); a speed
  source changed (land_tip_elapsed source set to `dir:var/pipeline` or conveyor_end_states field set to
  `elapsed_ms`); one link list emptied.
- Expected table asserted independently in the test: the complete 21-entry class to phase mapping —
  plan: BLOCKED:plan-gate, BLOCKED:needs-spec, BLOCKED:admit:preflight, BLOCKED:packet-over-budget;
  build: BLOCKED:pr-open, BLOCKED:ROLE_NO_RESULT, BLOCKED:ROLE_TIMEOUT, BLOCKED:SECOND_REVIEW_STALE,
  BLOCKED:replay-fail, BLOCKED:replay-checkout, PARKED:pr-ci-red, BLOCKED:pr-ci-unavailable,
  CANCELLED:operator, BLOCKED:land--15, BLOCKED:reviewer-gate, BLOCKED:BUILDER_NOT_DONE,
  BLOCKED:CANDIDATE_ESCAPES_PATHS, BLOCKED:CANDIDATE_NOT_DESCENDANT, BLOCKED:pr-land-unverified;
  verify: BLOCKED:verify-refused, BLOCKED:boxes-open.
  The rendered `docs/operations-map.md` must assign each of the 21 classes to its phase in the Breaks table;
  CLOSED is not in Breaks and the unknown class `BLOCKED:mystery` appears in Unmapped; the manifest breaks
  count is 21.
- Breaks negative specimens required to fail the assertion (manifest copy in the output fixture): one class
  deleted (20 entries); BLOCKED:boxes-open moved from verify to plan; a wildcard string entry
  (`BLOCKED:ROLE_*`) added in place of its concrete classes.
- Planted at parent: the parent script rejects `--operations-map-derive` with exit 2; control `1 pass`.
