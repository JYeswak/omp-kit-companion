### Fixed

- The conveyor's tracked model-labs router now selects a reviewer from a different model family than the builder and refuses at admission with `ROUTE_NO_DISTINCT_REVIEWER`, naming every candidate tried and why none supplies a different family, when all reviewer candidates share the builder's family; no builder, claim, or checkout starts.
