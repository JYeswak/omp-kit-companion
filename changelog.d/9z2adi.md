### Fixed

- `br update --claim` and `--status in_progress` now evaluate the plan gate through the shipped `omp-kit planning gate` command instead of importing `src/planning-score.ts` with `--eval`, so installed releases without source modules admit a green claim and still refuse a missing verdict as `VERDICT_MISSING`.
