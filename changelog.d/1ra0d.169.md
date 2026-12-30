### Fixed
- `omp-kit slice-verify` still removes the created shellcheck container by id when `docker cp` hangs, and a wedged daemon returns `SHELLCHECK_UNAVAILABLE` inside the per-call bound (ompkit-1ra0d.169).
