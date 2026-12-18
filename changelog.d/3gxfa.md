### Fixed
- **Quarantine expiry retires entries on the ovnfs NFS mount instead of returning `delete-quarantine-failed` forever.**
  The ovnfs mount has no `RENAME_EXCL` (`renamex_np RENAME_EXCL` answers ENOTSUP 45), so `renameRetirementExclusive` always
  returned false there and an expired quarantine entry under a checkout could never be deleted. On a mount that reports the
  no-replace rename unsupported, the staging rename now fails closed when the destination already exists and otherwise uses
  the ordinary rename (the staging name is a 128-bit nonce in the same directory).
- **The scratch suite is green at its own tree:** the failed-expiry bucket case pins `OMP_KIT_SCRATCH_ROOTS` to a fixture root
  and `SCRATCHMARK1` names a seat in its owner file (FoggyTower's fixture fix for `ompkit-ed9s3`, commit 445bcd1469).
