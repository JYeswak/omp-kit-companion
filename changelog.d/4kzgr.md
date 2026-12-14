### Fixed

- The scheduled launcher is a byte copy of one release, refreshed only by `service install`, so an update job that is
  SKIPPED or interrupted moves the active release while every scheduled kit job keeps executing the previous build —
  and the launcher's own `--version` cannot show it, because it resolves the version from disk. Measured on this host
  before the fix: `service/omp-kit-svc` was byte-identical to `releases/0.2.198/bin/omp-kit` (`cmp` rc 0) and different
  from `releases/0.2.199/bin/omp-kit` (rc 1), its `.source` record named the 0.2.198 binary, while `omp-kit-svc
  --version` printed 0.2.199; the 0.2.199 job receipt was `SKIPPED` with `activeVersion 0.2.198`, `relink NOT_RUN`,
  `service NOT_RUN`, and carried no launcher digest at all.
- `observeServiceLauncher(prefix)` now measures what the scheduled job would execute: the launcher's own sha256, the
  release binary its record names, the active release's sha256, and a verdict of `OK`, `STALE`, `UNKNOWN` or `ABSENT`.
  `ABSENT` means nothing is scheduled, so nothing can be stale; `UNKNOWN` is a refusal to claim currency, never a pass.
- Every kit-update job receipt now carries that observation, on every path including `SKIPPED`, and
  `kitUpdateJobOverall` reads `STALE` or `UNKNOWN` as FINDINGS. A skipped job whose launcher runs other bytes than the
  active release can no longer read OK.
- The copy mechanics, the release contents and the job list are unchanged.
  3 new tests plus 10 existing in `tests/cli/service-launcher.test.ts` (13 pass, 0 fail, 70 assertions), each new one
  killed by a planted mutant: forcing the verdict to `OK` fails the stale test, dropping the launcher clause fails the
  receipt test, and skipping the refresh fails the refresh test. `tests/cli/kit-update-job.test.ts` stays 33 pass / 0
  fail; the repository typecheck reports the same 468 errors at this commit and at its parent, so the diff adds none.
  Bead: ompkit-4kzgr.
