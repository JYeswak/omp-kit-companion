### Fixed
- `omp-kit pipeline serve` and `pipeline run` now default their role labels to `<seat>-builder-<bead>`, `<seat>-reviewer-<bead>` and `<seat>-verifier-<bead>`, so beads served concurrently by one seat no longer share a builder label and are no longer refused `SEAT_BUSY` at admit; `--builder-label`, `--reviewer-label` and `--verifier-label` still win (ompkit-pgb5h).
- `omp-kit pipeline run --help` now names those defaults for `--builder-label`, `--reviewer-label` and `--verifier-label` (ompkit-pgb5h).
