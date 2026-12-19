### Added

- **`omp-kit planning round --close N --out DIR` decides the planning stop rule in code.** It reads the round plan
  snapshots under `--out` (the `rounds.jsonl` rows, or `round_<n>.md` copies beside it), computes the line-level
  change between consecutive rounds, and prints `STOP` only after two consecutive rounds changed under 5% of the
  plan's lines or changed wording alone; one quiet round, or any later noisy round, prints `CONTINUE`. A model never
  decides the verdict.
- **`omp-kit planning round --beads EPIC` polishes an epic's beads in place through `br`.** Every rewrite is
  validated before any write: a bead whose rewrite drops one of the five prior-art lines (`GOAL`, `NATIVE`,
  `EXISTING`, `DECISION`, `BEST`) refuses the whole pass, and the epic's bead count never changes.

Bead: ompkit-tpbxb
