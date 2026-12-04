### Fixed
- `omp-kit pipeline run` now waits (up to 5 s, `PIPELINE_CHECKOUT_WAIT_S`) for a freshly created ovnfs checkout to become visible before it spawns a role or replay in it, and a spawn that still fails ENOENT ends `BLOCKED:spawn-failed` with the claim and holds released instead of escaping as an unhandled error that left the ledger BUILDING (ompkit-1fvsj).
