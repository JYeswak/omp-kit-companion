### Fixed
- The release reparent fixture copies every script `release-local.sh` uses from the checkout before the cutter starts, and fails with `RELEASE_FIXTURE_DEPENDENCY_MISSING` naming the relative path when a required file was not copied.
