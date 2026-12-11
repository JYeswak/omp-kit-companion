### Fixed

- Kit updates run four live smoke scenarios plus the existing negative control instead of replaying the full live scenario suite. Release qualification still runs every scenario, and a failed install smoke still triggers rollback.
- If resources are busy, the installer reports the new version as active but unverified instead of waiting in the test queue. A deferred smoke is not a pass.
