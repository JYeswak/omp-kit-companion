### Fixed

- `fleet-guard` OVNFS-GUARD1 now refuses only actual `ovnfs new` creation. Inert commands that merely mention `new`, `-n`, or `ovnfs` (loop/help/Board text, read-only `ovnfs help new`) return not-applicable without checkout-cap reads or stamps; unsupported, complex, or unresolved creation remains refused. Backed by `proofs/fleet-guard-checkout-intent` and matcher/consumer regressions. (`ompkit-ovnfsleak1-w1szsa`)
