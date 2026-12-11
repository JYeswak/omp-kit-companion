### Fixed
- Hosted CI's push conclusion now runs only fast checks (lint, typecheck and the measured short test set in five balanced shards, about four minutes); the long suites, macOS contracts, ladder behavior and over-threshold fresh-gate files run in the non-blocking ci-long.yml lane, which never gates releases.
