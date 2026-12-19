### Added

- `omp-kit frontend check` auto-selects a sole look, accepts `--look NAME` for one named look, and checks every look with `--all`.
- UI bead closes require passing frontend evidence for the reviewed export and a matching screenshot digest. The flywheel guard withholds finalized readiness claims after observed UI edits when the current evidence is missing or stale.
