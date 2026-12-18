### Fixed

- `omp-kit land` now releases the caller's Board reservations for the exact paths it published once publication succeeds, prints `released N path(s) published under <sha>`, names any unrelated reservations still held, and leaves every hold in place when a land is refused.
