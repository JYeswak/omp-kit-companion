### Fixed

- `fleet-guard` OVNFSLEAK1 no longer refuses an ordinary `omp-kit scratch new` command with an EXIT cleanup trap when unrelated text contains a generic `new` token: creation hints are evaluated per parsed command, and inert mentions of `ovnfs`/`new` do not trigger checkout creation refusals. Real, complex, and multi-checkout `ovnfs new` refusals and ownership/cap controls are unchanged.
