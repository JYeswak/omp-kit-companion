### Fixed

- Release retention now runs after a successful update even when refreshing a foreign repo hook reports a failure; the hook failure stays `FINDINGS` and its repo is untouched.
- An unreadable `.pinned` release list refuses retention with `KIT_RETENTION_PINNED_UNREADABLE` instead of treating pins as absent; active, running, pinned and protected rollback releases survive.
