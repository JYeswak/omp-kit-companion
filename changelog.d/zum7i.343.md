### Fixed
- Release qualification rejects an invalid suite width before probing workers and reports the first completed failing file without waiting for the remaining tests. The notice includes the test and worker when known. Only the complete exact-tree verdict can qualify a release.
