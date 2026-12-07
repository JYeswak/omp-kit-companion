### Fixed
- The snapshot-publication test now scales its hook-installer deadline with host load (30 s x load per core x 4, clamped 1 to 4, honoring `OMP_KIT_LOAD_OVERRIDE`), so a loaded Mac no longer kills the install mid-way.
