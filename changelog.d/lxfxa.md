- `omp-kit scratch apply` no longer reports OK with zero rows when a scratch root cannot be read. The
  readdir failure in `eachSessionDir` was swallowed, so the unreadable root contributed no rows and
  `failed` stayed 0; a partial sweep was indistinguishable from a clean one while a dead directory was
  left unreaped. Apply now names the unreadable roots in the receipt (`unreadable_roots`) and returns
  `overall: PARTIAL` instead of `OK`, exiting 1. The cursor contract is deliberately unchanged: an
  earlier attempt restarted the walk whenever a root was unreadable, which pinned a persistently
  unreadable root to the first `entryBudget` rows forever and starved the rest of the pool. A guard
  test (budget below pool size, six runs, all rows eventually judged) holds that open.
