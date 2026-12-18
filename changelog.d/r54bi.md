### Changed

- The conveyor no longer puts a token cap on roles to begin with (ompkit-r54bi, J-2026-12-17-05): with no flag and no `PIPELINE_<ROLE>_MAX_TOKENS` env the role budget is `null` (unbounded) instead of the built-in 4M/2M/2M defaults, which parked 25 runs in 3 days. An explicit flag or env still caps that role, and a present-but-invalid value is still refused.
- `tests/pipeline/run.test.ts` asserts the unbounded default budgets so the main-role verdict matches the unchanged-behaviour change above (PR #984).
