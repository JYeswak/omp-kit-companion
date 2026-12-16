- A pipeline whose PATH lacks `omp` no longer claims a bead. The role binary is resolved once, before any
  side effect (`PIPELINE_OMP` when set, else the first executable `omp` on PATH); when it does not resolve to an
  executable file, `pipeline run` and `pipeline serve` refuse `OMP_NOT_FOUND` and no bead is claimed, reserved or
  checked out. Measured 2026-12-04 21:21Z: a chief chain run for `ompkit-y011g` under a supervised service env
  claimed, reserved and opened a checkout, then ended `BLOCKED:spawn-failed` on ENOENT `omp`; `pipeline serve` run
  as a service would have failed every bead that way. Spawns now use the resolved absolute path, and
  `tests/pipeline/omp-resolve.test.ts` pins the refusal, the untouched bead, the absent tracker/kit/checkout
  calls, and the absolute path the builder is spawned through.
