- Every kit bead read is now lock-free: `readBeadFields` and the reviewer's `readBeadFacts` read the exported
  JSONL (`br --no-db`) or bound the database read with `--lock-timeout`, so a read no longer waits on the
  tracker's DB write lock. Measured before the change on a loaded host: three consecutive `br show` calls each
  blocked 30 s, and a real land's close refused with `br show <bead> failed (rc null): no output`.
- Added `tests/cli/bead-read-nolock.test.ts`, which plants the argv so a reverted read path fails the test.
