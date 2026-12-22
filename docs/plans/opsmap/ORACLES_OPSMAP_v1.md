# OPSMAP1 (revision 2): independent expected observations

Expected observations, not execution receipts. An examiner compares the parent assertion and each named
mutation on the candidate. Every planted run uses the identical named test selector as its control and
counts the pass/fail lines (`N pass`, `M fail`).

## manifest (tests/cli/lifecycle.test.ts)

The test `OPSMAP1 manifest v2 links` loads the module from `process.env.LIFECYCLE_MODULE` when set (the
planted parent copy), otherwise `../../src/lifecycle.ts`. Parent anchor: `src/lifecycle.ts` /
`validateLifecycleManifest`.

- Control: a fixture version 2 manifest with every row carrying `links:[{to,via}]`, top-level `speeds` and
  `breaks` validates to `[]`; a link to an unknown phase returns exactly one finding starting
  `LIFECYCLE_LINK_UNKNOWN_PHASE:`; a missing `links` row returns `LIFECYCLE_LINK_MISSING:`; a `via` entry
  that is neither a registry verb nor an existing repo path returns `LIFECYCLE_LINK_VIA_UNRESOLVED:`; a
  version 1 manifest still validates to `[]` and `lifecycleGaps` keeps its old list.
- P-MAN-VERSION: parent copy of `src/lifecycle.ts` receives the same version 2 fixture and returns
  `LIFECYCLE_MANIFEST_VERSION:` instead of `LIFECYCLE_LINK_UNKNOWN_PHASE:`; the assertion on the code
  fails (rc 1). This isolates link validation from version rejection: the candidate accepts v2 first and
  then reports the named link defect.
- P-MAN-V1: a candidate-side mutation that requires `links` on version 1 rows breaks the existing v1
  fixture test `LIFECYCLEMANIFEST1: the shipped manifest validates` or the loop-close v1 fixture; the
  control asserts v1 stays `[]`.

## map-render (tests/cli/operations-map.test.ts)

The test `OPSMAP1 render link chain` loads `renderLifecycleDoc`, `renderOperationsMapDoc` and the types
from `process.env.LIFECYCLE_MODULE` when set, otherwise `../../src/lifecycle.ts`. Parent anchor:
`src/lifecycle.ts` / `renderLifecycleDoc`.

- Control: `renderLifecycleDoc(v2Fixture)` contains a `## Links` section listing every edge `from -> to`
  plus its `via` label (or `gap` when `via` is empty); `renderOperationsMapDoc(manifest, metrics)`
  contains the frontmatter, the generated marker, a `flowchart LR` block with every phase node and link
  edge, a Speeds table, a Breaks table with an unmapped row, and a Gaps list; two consecutive calls return
  identical bytes; a metric with `unknown: true` renders `UNKNOWN` and never `0`.
- P-RENDER-PARENT: the planted parent copy of `src/lifecycle.ts` has `renderLifecycleDoc` but ignores the
  `links` field, so the `## Links` assertion fails (rc 1) after the module loaded; no import error.
- P-RENDER-CLOCK: candidate mutation that inserts a constant clock string in the renderer breaks the
  golden equality assertion (deterministic mutation, not two clock reads that may agree).

## derive (tests/cli/operations-map.test.ts)

The test `OPSMAP1 derive fixture counts` runs the script named by `process.env.OPSMAP_SCRIPT` (the planted
parent copy) or `scripts/lifecycle-check.ts` as a child process against a fixture root. Parent anchor:
`scripts/lifecycle-check.ts` / `main`.

Fixture shape mirrors the native ledger (src/bead-pipeline.ts:176-202 and src/planning-stations.ts:76-107):
files `bead.json` / `bead.attemptN.json` with `v:1, bead, repo, attempt, state`; one `state` per file;
`*.result.json` excluded; a duplicate `bead/attempt` keeps the newest mtime; a ledger whose `repo` does
not resolve to the fixture root is ignored; state classes are CLOSED, BLOCKED:*, PARKED:*, CANCELLED:*
(terminal) and ADMITTED/BUILDING/REVIEWING/LANDING/VERIFYING/DEFERRED:* (ignored). Land-tip events follow
src/land.ts:517-545 rows `{version:1, at, event, candidate, base, elapsed_ms}`.

- Control on fixture root R: ledger has 5 valid files — `a.json` CLOSED (mtime newer), `a.attempt1.json`
  BLOCKED:plan-gate (older, deduped away), `b.json` BLOCKED:needs-spec, `c.result.json` ignored,
  `d.json` repo other-dir ignored -> sampled_attempts 2, end_states {CLOSED:1, "BLOCKED:needs-spec":1};
  land events have 3 rows PUBLISHED 100, 300, 500 ms -> by_event PUBLISHED 3, elapsed_ms n 3, median 300,
  p95 500 (lower-median and nearest-rank rules stated in the plan); the written metrics match these
  numbers. Second run byte-identical after shuffling file mtimes with equal order.
- P-DERIVE-PARENT: parent copy of `scripts/lifecycle-check.ts` rejects the unknown `--operations-map-derive`
  flag with exit 2 and a usage line; the test expecting exit 0 and the metrics file fails (rc 1).
- P-DERIVE-ZERO: a candidate mutation that returns 0 for an absent ledger dir breaks the absent-source
  case below.

## absent source (tests/cli/operations-map.test.ts)

The test `OPSMAP1 derive absent source UNKNOWN` uses the same script path override.

- Control: fixture root with a land-events file and no `var/pipeline`: metrics.land_tip is computed (n 3,
  median 300) and metrics.conveyor.unknown is true, end_states {} never 0; then a root with ledger and no
  events file: conveyor computed, land_tip unknown true. A root with neither source: both unknown true.
- P-ABSENT-PARENT: planted parent copy rejects the flag with exit 2 (rc 1 against the exit 0 assertion).

## check / drift (tests/cli/operations-map.test.ts)

The test `OPSMAP1 check doc drift` runs the script with `--operations-map-check --root <fixture>` on a
clean directory with no `.git` and no untracked state.

- Control: a fixture with matching docs/lifecycle.json, docs/operations-map.metrics.json and
  docs/operations-map.md exits 0; mutating one metric in the doc exits 1 and prints exactly
  `OPSMAP_DOC_DRIFT: docs/operations-map.md does not match docs/lifecycle.json and
  docs/operations-map.metrics.json`; deleting the doc exits 1 with `OPSMAP_DOC_ABSENT:`; a missing
  snapshot exits 1 with `OPSMAP_METRICS_ABSENT:`.
- P-CHECK-PARENT: planted parent copy rejects `--operations-map-check` with exit 2 (rc 1).

## gate (tests/cli/operations-map.test.ts)

The test `OPSMAP1 gate ci registration` reads the workflow named by `process.env.OPSMAP_CI` when set,
otherwise `.github/workflows/ci.yml`. Parent anchor: `.github/workflows/ci.yml` / `lifecycle` (word in
the existing lifecycle-check step).

- Control: the workflow text contains the operations-map check step (`--operations-map-check`) beside the
  lifecycle manifest step, and `ci-long.yml` also contains it.
- P-GATE-PARENT: the planted parent copy of `ci.yml` has the lifecycle-check step but no
  `--operations-map-check` token, so the assertion fails (rc 1).
