### Fixed
- `omp-kit pipeline run` now returns its bead to `open` with no assignee when a run ends BLOCKED or PARKED, after the block comment and recorded in the ledger, so the next run is admitted instead of refused `NOT_OPEN` (ompkit-aw36a). A bead held by anyone other than the builder label is left alone; CLOSED is unchanged.
