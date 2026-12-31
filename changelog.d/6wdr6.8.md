### Added
- The release gate now runs the clean-room lifecycle for the exact candidate on `darwin-arm64` and `linux-x64` (install into a clean HOME and fresh Git project, then status, doctor, project add, preflight, commit, land, verify, and update), refuses any required step failure with the failing command and platform, and retains the binding release version and asset digests.
