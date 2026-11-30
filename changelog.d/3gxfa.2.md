### Fixed
- `scratch plan` reuses session lease observations and bounds size and age scans. Incomplete previews return `PARTIAL` with `UNKNOWN` sizes instead of waiting for every tree or presenting incomplete byte totals as exact.
- Partial scratch previews skip cleanup candidates whose size or lease state is unproven, including in progress output and cleanup totals.
- Scratch quarantine rechecks the owner’s recorded leases even when its label is invalid; held or unproven leases keep the directory in place.
- When the open-file snapshot overflows, `scratch plan` still distinguishes clear nested work directories from ones with open files.
