### Fixed

- Release package coverage now runs the installed `omp-kit next --role worker --json` against synthetic 10-, 50-, and 51-bead legacy `br` trackers, a 50-row response hiding a P0, and a capped no-eligible response; it checks the exact action, the `ready_list_incomplete` field and sentence for exactly 50 rows (JSON and text), and rc 3 UNKNOWN naming ready when the capped list has no eligible row. Known limit: a cap at any count other than 50 is not detected and is not a completeness guarantee.
