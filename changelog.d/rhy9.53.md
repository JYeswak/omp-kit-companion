### Fixed

- Release package coverage now runs the installed `omp-kit next --role worker --json` against a synthetic 51-bead legacy `br` tracker, a 10-bead control, and a 51-bead tracker whose continuation page is still capped; it judges the exact top-bead action, any explicit incompleteness, and requires rc 3 UNKNOWN naming the ready source when the continuation cannot complete.
