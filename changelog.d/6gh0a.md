### Fixed
- `omp-kit land --exact-parent` now runs the candidate's gate with the exact parent it verified as the gate base, so a checkout made before a release cut no longer refuses on changelog fragments the cut already folded; the gate still selects tests for a renamed file's old path (ompkit-6gh0a).
