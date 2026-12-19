- The two kit bead reads the conveyor and the reviewer's approval depend on now bound their lock wait:
  `readBeadFields` and `readBeadFacts` pass `--lock-timeout 5000` to `br show`, so a read that cannot take
  the tracker's write lock fails fast instead of consuming its whole deadline. Measured before the change on
  a loaded host: three consecutive `br show` calls each blocked 30 s, and a real land's close refused with
  `br show <bead> failed (rc null): no output`.
- The data source is unchanged on purpose: a fixture tracker answers on stdout and exports no JSONL, so a
  `--no-db` read would be wrong rather than faster. The flag trails the subcommand because a fixture tracker
  dispatches on `$1`/`$2`.
- A `br` lock refusal writes its `DATABASE_LOCKED` cause to stdout, so the failure now falls back to stdout
  when stderr is empty instead of printing a bare `failed (rc 2):`.
- Scope, stated plainly: this covers the two readers the pipeline and the approval path depend on. Other
  `br show` call sites are still unbounded and remain follow-up work.
- Added `tests/cli/bead-read-nolock.test.ts`, which plants the argv so a reverted read path fails the test.
