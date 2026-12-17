### Fixed
- **pipeline: role failures name the model and the flag to change it, and a provider refusal falls back to the next configured model.** A failed role records its spawn argv and the child's stderr tail in the ledger; park and block details name `--<role>-model`, the failed model, the Board channel when missing, and `--<role>-max-tokens`/`PIPELINE_<ROLE>_MAX_TOKENS` for a budget park. `pipeline run --help` now lists the three role budget flags, and a usage-limit or provider refusal advances to the next listed model instead of parking on the first unavailable provider.

Bead: ompkit-ddzug
