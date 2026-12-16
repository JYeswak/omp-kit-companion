### Added

- `omp-kit heavy --priority release` gives due release work priority with a bounded wait, without bypassing disk or slot checks. `omp-kit heavy check-lease LABEL` verifies a live inherited slot without acquiring another. The release controller still uses its existing path until the new CLI is installed.
