### Fixed
- The CI poller now reconciles hosted main: a tracked commit with green hosted CI and no stored verdict wakes the existing release-qualification queue, refused executions record a typed reason on the request instead of leaving it overdue, and the tick reports the settled request and stored verdict.
- Release-qualification Board posts name the verdict's exact-tree log family instead of a per-run log path, so a retry with the same idempotency key posts identical bytes and is no longer refused for key reuse.
