### Fixed

- `omp-kit verify` now judges `-> rc N, prints X` by its own parts. The comma form matched no expectation
  branch and fell through to the literal-needle judge, so a box whose command exited 0 and printed the text
  reported `output lacks "rc 0, prints X"` - while the same detail line recorded the child's rc 0 and the
  printed text. `and` and `,` are the same separator; the predicate is unchanged.
- That spelling is not a typo an author should stop making: bead-lint accepts it, and 41 acceptance boxes in
  one tracker's export use it against 5 for the `and` form. Each was unpassable, so those beads could not
  close through the one non-author close verb. Two of them (`skill-library-growth-22cq` boxes b and c)
  flipped from fail to pass on the separator alone.
- The same separator also makes an expected NON-ZERO rc expressible: `rc 2, prints X` is judged by its
  parts and passes when the child really exits 2 and prints X. Before, a compound form with a non-zero rc
  was refused with `positive output expectation requires rc 0`, because the compound branch sits above that
  gate. This matches what the `and` form already meant, but it is a widening beyond the comma spelling, so
  it is stated here rather than implied.
- Not changed, and named so it is not mistaken for covered: `migrationReason` (`src/verify.ts:2047`) keeps
  its own copy of the `and` grammar for the migration inventory's rc heads. It never counted a comma-form
  head before this change either, so nothing regressed; the two grammars simply remain separate.
