### Added

- `omp-kit frontend check` auto-selects a sole look, accepts `--look NAME` for one named look, and checks every look with `--all`.
- UI bead closes require passing frontend evidence for the reviewed export and a matching screenshot digest. The flywheel guard withholds finalized readiness claims after observed UI edits when the current evidence is missing or stale.
- A standalone label update cannot shed `ui` or `frontend` from a UI bead to bypass that close gate; `--remove-label`, `--set-labels`, `--labels` and `br label remove` or `rename` are refused when they would drop the gating label.
- `DESIGNGATE1` refuses a batch `br label remove` that would drop `ui` or `frontend` from a UI bead, even when that bead is not the first target.
- Readiness checks cover shell edits as well as editor writes. Readiness and UI close replay the frontend verifiers against the exact reviewed build and require an independent approval that passed the good render and rejected a planted broken render for judge items.
