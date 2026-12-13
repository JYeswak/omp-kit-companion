### Fixed

- `omp-kit` cache retention no longer removes a file a live process holds when the home
  directory sits under a symlinked prefix (macOS `/var` -> `/private/var`). `lsof` reports
  physical paths, so the census never matched the textual cache root, the directory looked
  clear, and a held entry was retired. Reproduced on the unmodified tree: the real-snapshot
  test reported `OK` and the held file was gone. The census is now compared against both the
  caller's path and its physical form, and held entry names are taken from either form.
- A large open-file census can now recover instead of giving up. The previous local runner
  nulled the exit code on a timeout or a truncated pipe, which is fail-closed but never reached
  `takeLsofSnapshot`'s spooled full-name walk, so an overflowing census always returned
  `UNVERIFIED`. The census now uses the shared scratch runner, which carries the flags the
  recovery path needs; an unusable census still reports `UNVERIFIED` with zero removals.
