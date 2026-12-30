### Changed

- A changed source file now selects the test suite named after its subject, and a changed test always selects itself; `cli` is excluded as a subject because it is a collecting folder. Replayed over the last 40 landings of main: +0.3% selected files, and it selects the six reds that previously only appeared in the long run.
- `omp-kit land` now reports `post_push_verification: "unverified post-push"` in its result text and the `PUBLISHED` land-tip ledger row when `.omp/push-check` is unregistered or changed, instead of leaving a bare `SKIP` with a null `checked_sha`; a registered check that passes records `verified` with `checked_sha` set.
