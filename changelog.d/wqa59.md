### Fixed
- **fleet-lessons: an operator overlay that supplies the fleet list no longer needs an
  `intake_tracker` line.** The stock config ships `repos = []`, so the base parse computed no
  intake; an overlay with `omp-kit-companion` in `fleet.repos` now resolves the intake to that
  row's tracker instead of refusing `FLEET_LESSONS_INTAKE_NOT_REGISTERED` (`ompkit-wqa59`).

Bead: ompkit-wqa59
