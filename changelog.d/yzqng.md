### Fixed

- The pre-push gate now roots its exact-commit archive on the physical source
  repository when the caller is an `ovnfs` checkout, instead of inside that
  checkout. An ovnfs mount cannot rename without replacing, so owned scratch
  cannot be created there (`scratch-root-unsupported-mount`) and every selected
  suite that creates scratch failed for a reason the pushed change never caused:
  `extensions/fleet-guard.test.ts` is 38 pass / 0 fail in the physical canonical
  repository and 27 pass / 11 fail in every ovnfs checkout, so any candidate that
  changes a module those suites import inherited 13 unrelated failures and could
  not be published. The `.owner` record still names the real caller and pid, and
  every check still runs from the same exact commit extract.
