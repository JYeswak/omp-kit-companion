### Fixed

- `omp-kit ci status` no longer records a failed origin-remote probe as an `UNTRACKED` verdict. A failed probe on a cold cache, or next to a legacy tracked row that has no recorded path, now writes a probe-failed row that reads as `UNAVAILABLE`; a repository with two checkouts keeps both paths, so a failed probe for either checkout still finds the tracked row instead of overwriting it with `UNTRACKED`.
