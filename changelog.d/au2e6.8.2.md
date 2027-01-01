### Fixed

- `omp-kit preflight claim` now refuses a pod worker slot whose fleet-roster admission is candidate (or unreadable/unknown/missing) with `POD_SLOT_CANDIDATE`, unless the bead is the slot's admission-test bead; roster bytes are never changed.
