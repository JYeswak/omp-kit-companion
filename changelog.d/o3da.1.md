### Fixed

- CIOK1's planted negative is now a real one-line removal of the predicate, not a change to the fixture's data.
  The acceptance for `ompkit-o3da.1` box [b] requires `OMP_KIT_CIOK1_REPLAY=plant` to make the stale-success test
  fail. At the first landed head `585687f931b74efd01bf46cf8d507530a840cc8f` that variable existed nowhere, so
  control and plant ran the same assertions and both passed (`1 pass 0 fail` each), and the box was unprovable as
  written.
- The test now builds the real CLI twice with `Bun.build` and a `onLoad` plugin that rewrites only the *bundled*
  copy of the one predicate, `const unavailable = stale || …` to `const unavailable = …`. `src/ci-cache.ts` on disk
  is never modified, no production or threshold change is made, and the CLI reads no environment variable:
  `git grep OMP_KIT_CIOK1_REPLAY -- src` is empty.
- Measured: control `1 pass 0 fail` rc 0; plant `0 pass 1 fail` rc 1 with
  `Expected: 3 / Received: 0` at the UNAVAILABLE exit assertion; box [a] 5 tests 0 fail; box [c] 3 tests 0 fail;
  whole file 15 pass 0 fail. `git diff --stat` at the commit touches only this test and this fragment.
  Bead: ompkit-o3da.1. Accepted artifact: reviewed test-only patch `dTgsTieLCESyrH5GRj1WRw`.
