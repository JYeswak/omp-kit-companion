### Fixed

- Loop-close keeps a service’s open failure streak when its latest receipt is missing, skipped, or stale. It now requires a newer successful completion rather than a successful status lookup.
