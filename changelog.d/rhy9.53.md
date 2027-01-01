### Fixed

- Release package coverage now runs the installed `omp-kit next --role worker --json` against a synthetic 51-bead legacy `br` tracker and a 10-bead control, judging the exact top-bead action and any explicit incompleteness; the check is red on 0.2.243 and green on 0.2.242 and the repaired candidate.
