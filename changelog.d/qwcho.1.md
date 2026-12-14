### Added

- `omp-kit stepback` core (STEPBACK1.1, ompkit-qwcho.1): a versioned question pool (`rules/stepback/pool.v1.json`, six kinds of five, copied from the chief's pilot), a draw that takes two to three questions from different kinds with OS randomness so the asked seat cannot pick or predict them, and an answer judge that resolves each answer's evidence — a file:line at a cited sha, a bead id, a Board message id, or a command the kit runs and records with its rc and output digest. An answer whose evidence resolves to nothing is refused `NO_EVIDENCE` and the kind is named.
