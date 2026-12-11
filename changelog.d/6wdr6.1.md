### Fixed

- `omp-kit land` now works in any Git repository, including a fresh `git init` checkout with no private working directory yet (a missing private root is skipped). Paths under an existing private directory are still refused. A private root that exists as a regular file now refuses as invalid; at the parent it was accepted. The land refusal names the source-act error code and repository path.
