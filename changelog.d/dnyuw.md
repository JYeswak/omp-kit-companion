### Fixed

- A HIGH-risk conveyor land can now supply the fresh second reviewer explicitly with `--second-reviewer LABEL` or `PIPELINE_SECOND_REVIEWER=LABEL`; the label is recorded in `ledger.secondReview` before `acceptSecondReview` validates it, preserving the builder, first-reviewer and seat freshness refusals. A HIGH-risk diff planned with no label refuses `BLOCKED:second-review-required`, naming the flag, the HIGH-risk paths and three fresh candidate labels. (`ompkit-dnyuw`)
