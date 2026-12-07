### Fixed
- A full-suite run whose omp version changes between the start probe and the end probe is no longer saved as a failure. The runner prints `FULL-SUITE: UNVERIFIED runtime changed; nothing cached` with the start and end runtime, keeps no record and no log, and exits 2. A failing run whose omp version stayed the same is still saved as FAIL.
