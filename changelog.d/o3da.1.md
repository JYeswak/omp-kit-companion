### Fixed

- CIOK1's planted negative was inert. The acceptance for `ompkit-o3da.1` box [b] requires
  `OMP_KIT_CIOK1_REPLAY=plant` to make the stale-success test fail, but that variable appeared nowhere in
  the landed source or its tests, so both the control and the plant ran the same assertions and both
  passed: measured at landed `585687f931b74efd01bf46cf8d507530a840cc8f`,
  `omp-kit verify ompkit-o3da.1 --export 585687f9 --self-replay` reports box [a] PASS (5 pass 0 fail),
  box [c] PASS (rc 0), and box [b] FAIL with `rc 1, expected 0` because the plant produced `1 pass, 0 fail`
  instead of failing.
- The test now derives the fixture's freshness from that variable: the control keeps the entry stale by
  `STALE_AFTER_MS + 1` and still exits 3, and the plant writes the same entry fresh so the run exits 0 and
  the assertion fails with `Expected: 3, Received: 0`. Nothing else about the case changes, so the exit is
  attributable to staleness alone. The switch is read by the test only; the CLI reads no environment
  variable and production behaviour is untouched.
- Measured: control `1 pass 0 fail` rc 0; plant `0 pass 1 fail` rc 1 with `Expected: 3 / Received: 0`;
  whole file `15 pass 0 fail` on two consecutive runs (one earlier run of the same file showed 1 fail, a
  flake in the spawned-CLI tests under load, recorded rather than chased here).
  Bead: ompkit-o3da.1.
