### Fixed

- The hourly cut no longer wedges on a draft it cannot resume. A kept draft was selected whenever its tag was an
  ancestor of `origin/main`, while the release refuses to resume one whose source is not the *tip* of `origin/main`;
  an ancestor-but-stale draft was therefore selected every hour and refused every hour, and no newer version was ever
  cut. Selection now asks the same question the release asks: a draft whose source is not current main is abandoned,
  named on stderr, and the next version is planned. Measured on `v0.2.200`, which stopped the cut from 11:48Z while
  `0.2.201` sat READY.
