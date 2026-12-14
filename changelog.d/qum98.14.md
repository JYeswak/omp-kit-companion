### Fixed

- `omp-kit doctor --scope dicklesworthstone` no longer spawns the retired Agent Mail CLI (`am`) or the
  superseded usage tracker (`caut`). Both were declared stack sources whose `--version` the doctor ran
  whenever they were present on PATH; Agent Mail is retired (J-2026-11-24-09) and `omp usage` replaces
  `caut`. Their registry rows and setup-table install rows are removed, and `br` is unchanged as the
  positive control. Bead: ompkit-upgradeloop-qum98.14.
