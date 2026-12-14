### Fixed

- The hourly cut no longer wedges on a draft it cannot resume. A kept draft was selected whenever its tag was an
  ancestor of `origin/main`, while the release refuses to resume one whose source is not the *tip* of `origin/main`;
  an ancestor-but-stale draft was therefore selected every hour and refused every hour, and no newer version was ever
  cut. Selection now asks the same question the release asks: a draft whose source is not current main is abandoned,
  recorded as an `ABANDON` decision with the draft, its source and main, and the next version is planned. Measured on
  `v0.2.200`, which stopped the cut from 11:48Z while `0.2.201` sat READY.
- The abandon branch is written to the decision log, not only to stderr, so the draft that was skipped and the reason
  are readable after the fact. The existing `v0.2.200` draft is left in place as the audit trail; the fix only stops
  the cutter from selecting it.
- That record names the draft tag, its source and main, but carries no version field, so it can never be mistaken for a
  resume or a cut of that version. A draft that is off main or older than the release still produces no versioned
  decision row, which is the property the existing autocut suite asserts.
