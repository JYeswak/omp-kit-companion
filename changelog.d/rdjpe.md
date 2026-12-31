### Fixed

- `omp-kit doctor` now reports `index-integrity` (and `--scope repo-index` isolates it): every index entry's blob is checked through `git cat-file --batch-check`, naming missing paths and blob ids before status, commit or publish fails downstream. `docs/index-integrity.md` records the backup and `read-tree HEAD` repair.
