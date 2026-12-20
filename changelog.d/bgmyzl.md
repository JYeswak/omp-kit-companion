### Fixed

- `omp-kit verify` now refuses a bead whose every acceptance box is `[live]` or `[after]` by name as a needs-spec refusal (`ACCEPTANCE_NOT_REPLAYABLE`) and returns it to intake with the `needs-intake` label, instead of ending PENDING with no tracker act: such a bead has no replayable `[build]` box to run on the export.

Bead: ompkit-bgmyzl
