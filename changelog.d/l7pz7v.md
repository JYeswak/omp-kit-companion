### Fixed

- `omp-kit verify` now routes an ACCEPTANCE_NOT_REPLAYABLE bead through the real tracker policy transitions (`in_review -> rework -> open` with its transition comment) before adding `needs-intake`, instead of planning the refused `in_review -> open` update and leaving the bead in review unlabeled; an already open bead is idempotent on the direct open + label act. (`ompkit-l7pz7v`)
