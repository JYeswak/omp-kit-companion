### Fixed

- Long-tier JUnit reports use the elapsed time of a single-file suite instead of summing overlapping test cases. Mixed-file suites keep per-file timing, and test failures still mark their files as failed.
