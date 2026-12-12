### Fixed
- Release readiness counts product changes from the published tag even when the local tag is missing or stale. It never fetches or changes local refs; an unverified published base is reported as unavailable, not as an empty release.
