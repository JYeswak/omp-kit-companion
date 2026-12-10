- `scripts/bead-paths-census.py` reports what the conveyor can actually start: open-ish, with a
  `paths:` line, skipped for a missing one, and runnable as written. One `br list`; `--blockers`
  adds the slow per-bead dependency pass.
- Pass `--db PATH` to census a specific tracker, including when using `--blockers`.
  The explicit tracker takes precedence over the ambient tracker.
- `tests/scripts/bead_paths_census_test.py` pins that the census agrees with itself on the live
  tracker and that a planted tracker with one bead missing the line counts it as skipped.
- `docs/beads-adoption.md` states the gate another project copies: admissibility, the discrimination
  rule (a filtered non-zero proves nothing unless a test matched and failed), the close streak, the
  capacity table, the two concurrency rules, and that an absence proves only that the instrument
  cannot see it.
