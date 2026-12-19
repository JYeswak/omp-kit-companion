- NEEDSINTAKEACT1 (ompkit-v9zhd6): `omp-kit verify` now runs its needs-intake act when it refuses
  `ACCEPTANCE_NOT_REPLAYABLE`. The bead leaves the review queue as `open` with the `needs-intake` label, and the
  JSON `acts` list is exactly the acts performed, instead of an act printed but never run.
