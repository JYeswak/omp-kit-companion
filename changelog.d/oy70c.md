### Changed

- The next-version advance after a cut now opens its own pull request for the exact metadata commit (`NEXT_VERSION_PR_PENDING <url>`) instead of calling `omp-kit land`, which refuses any commit no pull request carries; the pending step never pushes main and never retries a refused pull request open.
- The detached-head guard in the next-version writer is an `if` instead of `A && B || C`, so the pinned shellcheck reports no SC2015 finding for the file. Behaviour is unchanged.
