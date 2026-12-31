### Fixed

- `omp-kit checkouts reap` now records its scan scope explicitly in every receipt (`scan_scope.scope: "checkouts"` plus the `deferred` count of unprocessed rows), so a record can no longer hide skipped work as a classification.
- A checkout whose removal fails (for example a checkout holding a `0o555` directory) no longer loses the reason: the run continues to the remaining checkouts and the receipt reports the first refused path and errno (`rm-failed`, e.g. `EACCES`).
