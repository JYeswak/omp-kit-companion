### Added

- `omp-kit planning reviews --plan PLAN.md --findings FINDINGS.jsonl --dispositions DISPOSITIONS.jsonl [--table] [--json]` checks the finding-to-disposition join of a plan review: every finding has a disposition with evidence, criticals are verified by another lab (resolved through the model-labs table), and the generated reviews-table block matches the files.
