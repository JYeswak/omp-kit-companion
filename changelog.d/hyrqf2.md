### Fixed

- Release packages are byte-identical across machines: compile from relative source and output paths under the source root, and use `SOURCE_DATE_EPOCH` for the SPDX creation time when the build supplies it.
- `omp-kit repro check` live builds no longer depend on the checkout path or the build clock.
- Cross-target SBOMs report the target Bun runtime's component versions rather than the compiler host's.
