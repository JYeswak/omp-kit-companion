### Fixed

- Test processes now put a launchctl wrapper first on PATH: it passes read-only verbs through, records `bootstrap`/`load` labels without touching launchd, boots them out after the run (pass or fail), and fails the run when a recorded `com.omp-kit.test.*` label is still listed. Tests that must reach real launchd set `OMP_KIT_LAUNCHD_ALLOW_REAL=1`. (`ompkit-2kw1i`)
- The planted launchd preload regression test honors `TEST_PRELOAD`, so it can be pointed at a widened fixture in an isolated copy. (`ompkit-2kw1i`)
