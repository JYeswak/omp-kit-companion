### Fixed

- Service job claims now record the holder's process start (`ps -o lstart=`) and reclaim only by the kitlib incarnation classifier, so a claim whose pid was reused by another program is provably stale and is taken over instead of stranding the job behind a live-looking pid. A legacy claim that named no start keeps the signal-0 death rule, and an unreadable or unproven probe still refuses to steal. Covered by `tests/cli/claim-pid-reuse.test.ts` with a planted different start.
