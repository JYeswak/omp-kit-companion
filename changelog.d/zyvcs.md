### Fixed

- `omp-kit scratch` budget ledger: every read-modify-write (`createScratch` admission and merge, `releaseBudgetEntry`) now runs under one `privateLock` keyed on the ledger file, so concurrent `scratch new` and `release` can no longer lose each other's entry. The locked recheck re-applies the finished-child discount before enforcing the seat cap; lock errors map to `ledger-lock-refused`/`ledger-lock-busy` (create) or `false` (release); the lock deadline (30 s) exceeds the `lsof` probe ceiling (15 s). SCRATCHLEDGERRACE1 (ompkit-zyvcs).
