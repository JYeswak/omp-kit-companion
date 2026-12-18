### Fixed

- `omp-kit update status` (and every update path that asserts a rollback hold) no longer refuses on a historical degenerate `RESTORED` activation receipt whose postimage version is strictly older than the installed release: the hold scan skips such receipts before validation. Degenerate or mixed-prefix receipts at or above the installed version still fail closed with `KIT_UPDATE_HOLD_INVALID`, as does every receipt when the installed version cannot be read.
