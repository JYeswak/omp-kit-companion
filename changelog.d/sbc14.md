### Fixed

- The OMP source cache can reclaim owned staging left by a killed install. Concurrent installs of the same version keep the first verified result, and invalid cache entries can still be repaired.
