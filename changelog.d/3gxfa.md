### Fixed
- When a scratch reaper batch cannot finish even one candidate, the next run moves past the stalled root's part of the batch rather than starting over. Deferred candidates are retried after the cursor wraps, with the same safety checks.
