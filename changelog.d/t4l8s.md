### Fixed
- `omp-kit verify` now builds its replay export with `git init` and an alternates file onto the source's object directory (copying the source's `shallow` boundary), so it replays landed beads on a shallow repository whose local `main` lags `origin/main` instead of refusing every one with `EXPORT_FAILED` (ompkit-t4l8s).
