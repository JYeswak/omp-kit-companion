### Fixed
- **pipeline: a clean merge-queue re-parent is recorded as the landed SHA.** When land publishes a new successor commit carrying the approved candidate's patch unchanged (`range-diff IDENTICAL`), the conveyor now binds the approval digest to that successor and runs the verifier against it instead of ending `BLOCKED:pr-land-unverified`; any differing or unproven successor still refuses.

Bead: ompkit-9iuoe
