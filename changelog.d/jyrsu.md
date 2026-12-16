### Fixed

- `pipeline` no longer reports uncommitted builder work as saved and then destroys it: custody release, cancel, and `--new-attempt` now seal the snapshot with `ovnfs snap --wait`, confirm its exact id, checkout and tree through `ovnfs ls --json`, remove the checkout with `ovnfs rm --sticky-snapshots`, and confirm the snapshot is still listed afterwards. A snapshot that cannot be confirmed usable keeps the live checkout instead. The ledger records the sealed snapshot id and tree so `ovnfs new --from ID` reopens the work after removal.
