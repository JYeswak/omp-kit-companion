### Fixed
- `omp-kit pipeline resume` now accepts `--builder-model`, `--reviewer-model` and `--verifier-model`: each still-PENDING role moves onto the named model (with its fallbacks), while a role that already ran keeps its recorded model. A resume with no model flag keeps every recorded model. (ompkit-75qvk)
