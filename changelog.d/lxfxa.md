- `omp-kit scratch apply` no longer reports OK with zero rows when a scratch root cannot be read. The
  readdir failure in `eachSessionDir` was swallowed, and a saved cursor could then skip a readable
  root's rows, so a partial sweep was indistinguishable from a clean one while a dead directory was
  left unreaped. Apply now names the unreadable roots in the receipt (`unreadable_roots`), returns
  `overall: PARTIAL` instead of `OK`, and restarts the walk instead of trusting a cursor from a
  partial census.
