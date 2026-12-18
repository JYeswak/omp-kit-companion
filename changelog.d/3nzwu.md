### Fixed

- **The pre-push fresh gate judges its 180 s ceiling in compute-equivalent time under load instead of fixed wall.**
  `judge_budget` compared `elapsed - tests - queued` against a fixed 180 s of wall clock, so a gate that did
  its work was refused whenever fleet load inflated its wall: on 2026-12-18 candidate `ac2d116c62` ran 377
  tests GREEN in 531 s of wall under load1 63.5-82.2 and was refused for queue, not work. The ceiling now
  scales with the measured admission load: when the start/end load1 average is above one per CPU, the verdict
  judges `judged * ncpu / avg_load1` (the same file-budget `qualified-wall+cpu-equivalent` clock the per-file
  budget already uses) and both the RED refusal and the GREEN line record `judged_basis` with the `load_start`
  and `load_end` samples. A compute-equivalent overage still refuses; a quiet host keeps the fixed wall
  ceiling. Covered by `tests/cli/fresh-gate-deadline.test.ts`, which replays the incident samples
  (`[63.5, 89.3, 89.7]` to `[64.3, 76.3, 82.2]`) as GREEN where the old wall clock was RED.

Bead: ompkit-3nzwu
