### Fixed

- `omp-kit verify` now judges `-> rc N, prints X` by its own parts. The comma form matched no expectation
  branch and fell through to the literal-needle judge, so a box whose command exited 0 and printed the text
  reported `output lacks "rc 0, prints X"` - while the same detail line recorded the child's rc 0 and the
  printed text. `and` and `,` are the same separator; the predicate is unchanged.
- That spelling is not a typo an author should stop making: bead-lint accepts it, and 41 acceptance boxes in
  one tracker's export use it against 5 for the `and` form. Each was unpassable, so those beads could not
  close through the one non-author close verb. Two of them (`skill-library-growth-22cq` boxes b and c)
  flipped from fail to pass on the separator alone.
