### Added

- `omp-kit board-reap` now reaps open Board task cards whose work is provably gone: a referenced bead that is closed or cancelled, a cited candidate commit that is not an object in any candidate repo, or an assigned profile with no live session for the configured window. Each cancelled card records the exact evidence reason, a dry run reports the full would-reap set without cancelling anything, and cards with an open bead and a live assigned profile are never reaped. (`ompkit-0kdw5`)
