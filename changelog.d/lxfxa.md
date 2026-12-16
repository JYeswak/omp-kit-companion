- `omp-kit scratch apply` no longer reports OK with zero rows when a scratch root cannot be read. The
  readdir failure in `eachSessionDir` was swallowed, so the unreadable root contributed no rows and
  `failed` stayed 0; a partial sweep was indistinguishable from a clean one while a dead directory was
  left unreaped. Apply now names the unreadable roots in the receipt (`unreadable_roots`) and returns
  `overall: PARTIAL` instead of `OK`, exiting 1. The cursor contract is deliberately unchanged: an
  earlier attempt restarted the walk whenever a root was unreadable, which pinned a persistently
  unreadable root to the first `entryBudget` rows forever and starved the rest of the pool. A guard
  test (budget below pool size, six runs, all rows eventually judged) holds that open.
- The scheduled `scratch-reaper` job now reports the census verdict it actually reached. `applyScratch`
  already returned `PARTIAL` with the unreadable roots named, but the job rebuilt its own `overall` from
  `failed > 0` alone and dropped the count, so a reader of the saved receipt saw `OK` for a partial sweep
  at the only place the job records its result. `overall` now carries the census verdict (a failed action
  still outranks it as `FINDINGS`) and `stats.unknown` counts the roots the run could not inspect.
