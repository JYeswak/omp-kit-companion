### Fixed
- `omp-kit doctor --scope plugin_release` reports a running Kit version only when the active OMP session proves it loaded a verified release. A fresh process or updated profile link alone reports `UNKNOWN`.
- `omp-kit fleet kit-load` checks one seat by PID and session file, with an optional exact activation ID to verify a restart.
