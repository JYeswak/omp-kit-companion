### Fixed
- Require successful exits for positive verification contracts, support explicit exit-and-output assertions and numeric fields, reject misleading failure summaries, and retain every replay's exit status and output digest.
- Add `omp-kit verify migration-count` to report unresolved strict-verifier cutover boxes without syncing trackers or running acceptance commands.
- `omp-kit verify` now rejects grouped or otherwise non-integer named field values instead of comparing a prefix, and accepts dotted field names in replay boxes.
- `omp-kit verify` rejects malformed named-field expectations even when command output echoes the clause.
