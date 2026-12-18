### Changed

- `omp-kit land --exact-parent` (and `--queue`) carries the recorded approval and gate verdict across a re-parent when `git patch-id --stable` still matches the reviewed patch. The successor's merged tree is re-tested with the tests selected for its changed paths; a red or unrun re-test, a changed hunk, or a conflict still refuses by name. A re-parent receipt records the old/new SHA, parents, reviewed and published diff digests, stable patch-id, inherited trunk paths, re-test state and gate verdict; the pipeline's bead comment (and a break-glass land's) records the old/new SHA, patch-id and re-test result, and the conveyor's `pr-land-unverified` / `SECOND_REVIEW_STALE` checks accept the same receipt-bound reviewed diff digest.

Bead: ompkit-z6yym
