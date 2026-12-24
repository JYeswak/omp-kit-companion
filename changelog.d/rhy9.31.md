- `omp-kit planning score --repo PATH` on a repo with no plan yet now exits 0 with a `no plan yet, next step: write KICKOFF/PLAN` hint instead of exiting 3 UNKNOWN; malformed or unreadable existing plan inputs keep their fail-closed codes.

Bead: ompkit-rhy9.31
