### Fixed

- `omp-kit land` reports a busy local checkout as `REFUSED` with `CONVERGE_BUSY` after a verified push. It still returns the successful publication without waiting for the checkout or touching its lock.
