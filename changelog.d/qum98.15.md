### Fixed

- A rolled-back Kit release stays on hold instead of reinstalling itself. `omp-kit update status` shows the held version and any pending recovery. A newer release can install normally, or an operator can retry the held version with `--retry-held` and its certified release files.
- Rollback holds also match a symlinked install prefix, so `update status`, scheduled polling and apply cannot bypass them.
