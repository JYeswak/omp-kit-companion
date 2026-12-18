### Changed

- **`omp-kit project add` refuses to register a project whose plan fails the
  planning score.** A repo with a declared plan that scores `FAIL` now stops with
  `PLAN_GATE_RED` naming the failing metrics, before any roster, fleet-watch,
  turn-on, delivery or receipt write; the dry run (`--plan`) refuses the same way.
  A repo with no declared plan scores `UNKNOWN`, which is an absent plan rather
  than a failing one, so it is not gated. This is the first half of PLANGATE1
  (`ompkit-1ra0d.252`): no project gets build seats while its plan is red.

Bead: ompkit-1ra0d.252
