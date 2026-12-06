### Fixed
- `pipeline` reads each role's token spend on omp 19.4.4, where usage rides on the assistant `message_end` as `message.usage.totalTokens` (summed once per message, not again on the `turn_end` that repeats it). `pipeline digest` and `pipeline stats` stop printing UNKNOWN tokens, and `--builder-max-tokens` and its siblings can fire BUDGET_EXHAUSTED (ompkit-nt7j8).
