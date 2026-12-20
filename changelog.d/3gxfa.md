### Fixed
- When an expired scratch entry's open-file proof times out, `scratch-reaper` keeps the entry for the next run and reports an incomplete scan. Other eligible entries can still be reclaimed and counted. An unavailable proof that did not time out still fails closed.
