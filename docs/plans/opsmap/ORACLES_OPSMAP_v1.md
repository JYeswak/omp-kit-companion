# OPSMAP1: independent expected observations

Expected observations, not execution receipts. An examiner compares the parent assertion and each candidate
mutation; apply only the named branch change at the changed symbol. The test runs a positive control and all
named candidate cases, binding markers to exact effects or their absence.

## manifest

Existing parent anchor: `src/lifecycle.ts` / `validateLifecycleManifest` and / `renderLifecycleDoc`.
Control: a manifest whose every row names valid links/speeds/breaks validates with zero findings; the render
still prints the eleven phases table and now the link chain.

- `P-OPSMAP-LINKS` — a row whose `links` names an unknown phase is refused by name; a row that omits `links`
  is refused `LINK_MISSING`; a link verb that is not a registry verb is refused by name. Parent: accepts
  (no such field) and returns zero findings.
- `P-OPSMAP-SPEEDS` — a `speeds` entry with an empty source or field is refused; valid entries pass.
- `P-OPSMAP-BREAKS` — a `breaks` class mapped to an unknown phase is refused; a valid mapping passes.

## map-render

Existing parent anchor: `src/operations-map.ts` / `renderOperationsMapDoc` (new module at candidate).
Control: rendering twice produces byte-identical text; the document contains `flowchart LR`, all eleven
phase ids, a Speeds table, a Breaks table and the Gaps list; no timestamp appears.

- `P-OPSMAP-RENDER-LINKS` — dropping any phase's `links` from the manifest changes the rendered edge set
  and the drifted document fails the re-render equality. Parent: renderer emits a fixed chain with no input.
- `P-OPSMAP-RENDER-DETERMINISM` — inserting a clock read in the renderer makes two consecutive renders
  differ; the determinism assertion fails.
- `P-OPSMAP-RENDER-UNKNOWN` — a metrics row with state `UNKNOWN` renders `UNKNOWN`, never `0`.

## derive

Existing parent anchor: `scripts/operations-map.ts` / `deriveMetrics` (new script at candidate).
Control: given a fixture directory with a ledger file containing three end states and a land-tip file with
two durations, deriveMetrics writes a metrics JSON whose counts and medians are those numbers, sorted by key.

- `P-OPSMAP-DERIVE-ABSENT` — with the ledger directory absent, the metrics JSON carries `UNKNOWN` for the
  counts and `UNKNOWN` for the medians; never `0`, never a cwd-relative fallback. Parent fixture derives 0.
- `P-OPSMAP-DERIVE-DRIFT` — append one new end-state class to the ledger without re-deriving: `--check`
  exits 1 naming the changed class; re-deriving then checking exits 0.
- `P-OPSMAP-DERIVE-SORT` — reorder ledger rows in the fixture: the derived JSON is byte-identical.

## gate

Existing parent anchor: `scripts/fresh-gate.sh` / `main`.
Control: a staged tree with the operations-map step present and passing prints the step verdict; a mutated
metrics file makes the step red naming `OPERATIONS-MAP` drift.

- `P-OPSMAP-GATE-MUTATION` — mutate a metrics field in the tree: the gate step exits 1 and names the field.
  Parent: fresh-gate has no operations-map step, so the marker never prints.
